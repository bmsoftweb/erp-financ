import { Router, type Request } from 'express';
import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { masterPool as pool, transacao, hojeSql } from './db.js';
import { falha, rota } from './http.js';
import type { SessionData } from './session.js';
import {
  empresaDe, usuarioDe, parametros, contaParam, exigir, conferirPeriodo, conferirClassificacao, contaDoUsuario, filtroContas, auditar, ehAdmin, type Db,
} from './comum.js';
import { dataZ, dinheiroZ, idZ, textoZ, validar } from './titulos.js';

/**
 * Movimento de contas: lançamento direto (tarifa, rendimento, IOF), transferência, estorno de movimento e caixa
 * (abertura com troco, suprimento, sangria, fechamento com contagem e quebra). Saldo = saldo_inicial + Σ movimentos:
 * nada aqui muda saldo sem gravar fin_movimentos, e nada é apagado (estorno = linha inversa com estorno_de_id).
 */

const schemaDireto = z.object({
  conta_financeira_id: idZ,
  data: dataZ,
  tipo: z.enum(['entrada', 'saida']),
  valor: dinheiroZ,
  historico: z.string().trim().min(1, 'informe o histórico').max(255),
  documento: textoZ(60),
  plano_conta_id: idZ,
  centro_custo_id: idZ,
});
export type DadosDireto = z.output<typeof schemaDireto>;

const schemaTransferencia = z.object({
  conta_origem_id: idZ,
  conta_destino_id: idZ,
  data: dataZ,
  valor: dinheiroZ,
  historico: textoZ(255),
  /** Espécie que sai/entra (cheque, vale...); sem ela, dinheiro */
  forma_pagamento_id: idZ.nullish(),
});

/** Pessoa do movimento de baixa (para exibir e para a conciliação casar CPF/CNPJ) */
export const MOV_PESSOA = `
  LEFT JOIN fin_receber_baixas rb ON rb.id = m.receber_baixa_id LEFT JOIN fin_receber_parcelas rp ON rp.id = rb.parcela_id LEFT JOIN fin_receber_titulos rt ON rt.id = rp.titulo_id
  LEFT JOIN fin_pagar_baixas pb ON pb.id = m.pagar_baixa_id LEFT JOIN fin_pagar_parcelas pp ON pp.id = pb.parcela_id LEFT JOIN fin_pagar_titulos pt ON pt.id = pp.titulo_id
  LEFT JOIN cad_pessoas pe ON pe.id = COALESCE(rt.pessoa_id, pt.pessoa_id)`;

/** Saldo da conta no fim do dia */
export async function saldoEm(db: Db, contaId: number, data: string): Promise<Decimal> {
  const [[x]]: any = await db.query(
    `SELECT cf.saldo_inicial + COALESCE((SELECT SUM(IF(m.tipo = 'entrada', m.valor, -m.valor)) FROM fin_movimentos m WHERE m.conta_financeira_id = cf.id AND m.data <= ?), 0) AS saldo
       FROM fin_contas_financeiras cf WHERE cf.id = ?`,
    [data, contaId],
  );
  return new Decimal(x?.saldo ?? 0);
}

/** Espécie do caixa: forma de pagamento do movimento; sem forma ou forma do tipo dinheiro = Dinheiro (id null) */
export async function especieDe(db: Db, empresa: number, formaId: number | null | undefined): Promise<{ id: number | null; nome: string }> {
  if (!formaId) return { id: null, nome: 'Dinheiro' };
  const [[f]]: any = await db.query('SELECT id, nome, tipo FROM fin_formas_pagamento WHERE id = ? AND empresa_id = ?', [formaId, empresa]);
  if (!f) falha('Forma de pagamento (espécie) não encontrada.');
  return f.tipo === 'dinheiro' ? { id: null, nome: 'Dinheiro' } : { id: Number(f.id), nome: f.nome };
}

const ESPECIE_SQL = "IF(fp.id IS NULL OR fp.tipo = 'dinheiro', NULL, fp.id)";

/** Saldo da conta por espécie no fim do dia: Dinheiro primeiro (com o saldo inicial), depois as outras com saldo */
export async function saldosEspecie(db: Db, contaId: number, data: string): Promise<{ forma_pagamento_id: number | null; especie: string; saldo: string }[]> {
  const [l]: any = await db.query(
    `SELECT k, MAX(nome) AS nome, SUM(v) AS saldo FROM (
       SELECT ${ESPECIE_SQL} AS k, IF(fp.id IS NULL OR fp.tipo = 'dinheiro', 'Dinheiro', fp.nome) AS nome, IF(m.tipo = 'entrada', m.valor, -m.valor) AS v
         FROM fin_movimentos m LEFT JOIN fin_formas_pagamento fp ON fp.id = m.forma_pagamento_id
        WHERE m.conta_financeira_id = ? AND m.data <= ?) t
      GROUP BY k ORDER BY k IS NOT NULL, nome`,
    [contaId, data],
  );
  const [[cf]]: any = await db.query('SELECT saldo_inicial FROM fin_contas_financeiras WHERE id = ?', [contaId]);
  const dinheiro = l.find((x: any) => x.k == null);
  const saldoDinheiro = new Decimal(cf?.saldo_inicial ?? 0).plus(dinheiro?.saldo ?? 0);
  return [
    { forma_pagamento_id: null, especie: 'Dinheiro', saldo: saldoDinheiro.toFixed(2) },
    ...l.filter((x: any) => x.k != null && !new Decimal(x.saldo).isZero()).map((x: any) => ({ forma_pagamento_id: Number(x.k), especie: x.nome, saldo: new Decimal(x.saldo).toFixed(2) })),
  ];
}

/** Vendas no cartão registradas na sessão (não estornadas): quantidade e valor, para conferir os comprovantes */
async function cartaoDaSessao(db: Db, sessaoId: number) {
  const [[x]]: any = await db.query(
    `SELECT COUNT(*) AS quantidade, COALESCE(SUM(x.valor_bruto), 0) AS valor FROM fin_cartao_transacoes x LEFT JOIN fin_receber_baixas b ON b.id = x.receber_baixa_id
      WHERE x.caixa_sessao_id = ? AND (b.id IS NULL OR b.estornada_em IS NULL)`,
    [sessaoId],
  );
  return { quantidade: Number(x.quantidade), valor: new Decimal(x.valor).toFixed(2) };
}

/** Sessão de caixa aberta da conta (o movimento do caixa fica ligado a ela) */
export async function sessaoAberta(db: Db, contaId: number): Promise<number | null> {
  const [[x]]: any = await db.query("SELECT id FROM fin_caixa_sessoes WHERE conta_financeira_id = ? AND status = 'aberto' LIMIT 1", [contaId]);
  return x ? Number(x.id) : null;
}

async function conferirData(c: Db, s: SessionData, data: string) {
  if (data > (await hojeSql(c))) falha('Data no futuro: o movimento entra no dia em que acontece.');
  await conferirPeriodo(c, s, data);
}

/** Lançamento direto: movimento + classificação (conta do plano e centro analíticos) */
export async function lancarDireto(c: Db, s: SessionData, req: Request | null, d: DadosDireto, o: { origem?: 'lancamento_direto' | 'caixa'; natureza?: 'direto' | 'quebra_caixa'; caixaSessaoId?: number } = {}) {
  const empresa = empresaDe(s);
  await exigir(s, 'movimentar');
  const conta = await contaDoUsuario(c, s, d.conta_financeira_id);
  await conferirClassificacao(c, empresa, d.plano_conta_id, d.centro_custo_id);
  await conferirData(c, s, d.data);
  const valor = new Decimal(d.valor).toFixed(2);
  const [mi]: any = await c.query('INSERT INTO fin_movimentos SET ?', [{
    empresa_id: empresa, conta_financeira_id: conta.id, data: d.data, tipo: d.tipo, valor, historico: d.historico, documento: d.documento,
    origem: o.origem ?? 'lancamento_direto', caixa_sessao_id: o.caixaSessaoId ?? (await sessaoAberta(c, conta.id)), usuario_id: usuarioDe(s),
  }]);
  const id = Number(mi.insertId);
  await c.query('INSERT INTO fin_lancamentos SET ?', [{
    empresa_id: empresa, movimento_id: id, data_caixa: d.data, data_competencia: d.data, plano_conta_id: d.plano_conta_id, centro_custo_id: d.centro_custo_id,
    natureza: o.natureza ?? 'direto', sinal: d.tipo === 'entrada' ? 1 : -1, valor,
  }]);
  await auditar(c, s, req, 'fin_movimentos', id, o.natureza === 'quebra_caixa' ? 'quebra_caixa' : 'lancar', null, { ...d, valor });
  return id;
}

/** Transferência: uma saída + uma entrada com o mesmo transferencia_id, sem lançamento de DRE. Caixa não fica negativo. */
export async function transferir(c: Db, s: SessionData, req: Request | null, d: z.output<typeof schemaTransferencia>) {
  const empresa = empresaDe(s);
  await exigir(s, 'movimentar');
  if (d.conta_origem_id === d.conta_destino_id) falha('Escolha contas diferentes.');
  const origem = await contaDoUsuario(c, s, d.conta_origem_id);
  const destino = await contaDoUsuario(c, s, d.conta_destino_id);
  await conferirData(c, s, d.data);
  const valor = new Decimal(d.valor);
  const especie = await especieDe(c, empresa, d.forma_pagamento_id);
  if (origem.tipo === 'caixa') {
    const saldo = new Decimal((await saldosEspecie(c, origem.id, d.data)).find((e) => e.forma_pagamento_id === especie.id)?.saldo ?? 0);
    if (saldo.lt(valor)) falha(`Saldo de ${especie.nome} no caixa "${origem.nome}" insuficiente (R$ ${saldo.toFixed(2)}).`);
  }
  const historico = d.historico ?? `Transferência ${origem.nome} → ${destino.nome}`;
  const [ti]: any = await c.query('INSERT INTO fin_transferencias SET ?', [{
    empresa_id: empresa, conta_origem_id: origem.id, conta_destino_id: destino.id, data: d.data, valor: valor.toFixed(2), historico, usuario_id: usuarioDe(s),
  }]);
  const id = Number(ti.insertId);
  for (const [conta, tipo] of [[origem, 'saida'], [destino, 'entrada']] as const) {
    await c.query('INSERT INTO fin_movimentos SET ?', [{
      empresa_id: empresa, conta_financeira_id: conta.id, data: d.data, tipo, valor: valor.toFixed(2), historico: historico.slice(0, 255),
      origem: 'transferencia', transferencia_id: id, caixa_sessao_id: await sessaoAberta(c, conta.id), forma_pagamento_id: especie.id, usuario_id: usuarioDe(s),
    }]);
  }
  await auditar(c, s, req, 'fin_transferencias', id, 'transferir', null, { ...d, valor: valor.toFixed(2) });
  return id;
}

/**
 * Estorno de lançamento direto, transferência (as duas pontas) ou movimento do caixa: linha inversa na mesma data e
 * lançamentos de DRE invertidos. Movimento de baixa se estorna pela baixa; conciliado, só depois de desfazer.
 */
export async function estornarMovimento(c: Db, s: SessionData, req: Request | null, id: number, motivo: string) {
  const empresa = empresaDe(s);
  await exigir(s, 'estornar');
  const [[m]]: any = await c.query('SELECT * FROM fin_movimentos WHERE id = ? AND empresa_id = ? FOR UPDATE', [id, empresa]);
  if (!m) falha('Movimento não encontrado.', 404);
  if (m.estorno_de_id) falha('Esta linha já é um estorno.');
  if (m.origem === 'baixa' || m.origem === 'lote') falha('Movimento de baixa: estorne pela baixa, no título.');
  const [grupo]: any = m.transferencia_id
    ? await c.query('SELECT * FROM fin_movimentos WHERE transferencia_id = ? AND estorno_de_id IS NULL FOR UPDATE', [m.transferencia_id])
    : [[m]];
  for (const g of grupo) {
    await contaDoUsuario(c, s, g.conta_financeira_id);
    const [[e]]: any = await c.query('SELECT id FROM fin_movimentos WHERE estorno_de_id = ? LIMIT 1', [g.id]);
    if (e) falha('Movimento já estornado.');
    if (g.conciliado_em) falha('Movimento conciliado: desfaça a conciliação antes de estornar.');
    if (g.caixa_sessao_id) {
      const [[cx]]: any = await c.query('SELECT status FROM fin_caixa_sessoes WHERE id = ?', [g.caixa_sessao_id]);
      if (cx?.status === 'fechado') falha(`Sessão de caixa #${g.caixa_sessao_id} já fechada.`);
    }
  }
  await conferirPeriodo(c, s, ...grupo.map((g: any) => String(g.data).slice(0, 10)));
  const estornos: number[] = [];
  for (const g of grupo) {
    const [mi]: any = await c.query('INSERT INTO fin_movimentos SET ?', [{
      empresa_id: empresa, conta_financeira_id: g.conta_financeira_id, data: String(g.data).slice(0, 10), tipo: g.tipo === 'entrada' ? 'saida' : 'entrada', valor: g.valor,
      historico: `Estorno do movimento #${g.id}: ${motivo}`.slice(0, 255), documento: g.documento, origem: 'estorno', estorno_de_id: g.id,
      transferencia_id: g.transferencia_id, caixa_sessao_id: g.caixa_sessao_id, forma_pagamento_id: g.forma_pagamento_id, usuario_id: usuarioDe(s),
    }]);
    await c.query(
      `INSERT INTO fin_lancamentos (empresa_id, movimento_id, data_caixa, data_competencia, plano_conta_id, centro_custo_id, natureza, sinal, valor)
       SELECT empresa_id, ?, data_caixa, data_competencia, plano_conta_id, centro_custo_id, natureza, -sinal, valor FROM fin_lancamentos WHERE movimento_id = ?`,
      [mi.insertId, g.id],
    );
    estornos.push(Number(mi.insertId));
  }
  await auditar(c, s, req, 'fin_movimentos', m.id, 'estornar', { movimentos: grupo.map((g: any) => g.id) }, { estornos, motivo });
  return { estornos };
}

// ------------------------------------------------------------------ caixa

const valorZ = z.union([z.string(), z.number()]).transform(String).refine((v) => /^\d{1,13}(\.\d{1,2})?$/.test(v), 'valor inválido');

async function sessaoTravada(c: Db, s: SessionData, id: number) {
  const [[x]]: any = await c.query('SELECT * FROM fin_caixa_sessoes WHERE id = ? AND empresa_id = ? FOR UPDATE', [id, empresaDe(s)]);
  if (!x) falha('Sessão de caixa não encontrada.', 404);
  if (x.status !== 'aberto') falha(`Sessão de caixa #${id} já fechada.`);
  return x;
}

/** Abertura com o troco contado; uma sessão aberta por conta caixa */
export async function abrirCaixa(c: Db, s: SessionData, req: Request | null, d: { conta_financeira_id: number; valor_abertura: string }) {
  await exigir(s, 'movimentar');
  const conta = await contaDoUsuario(c, s, d.conta_financeira_id);
  if (conta.tipo !== 'caixa') falha(`"${conta.nome}" não é uma conta do tipo caixa.`);
  await c.query('SELECT id FROM fin_contas_financeiras WHERE id = ? FOR UPDATE', [conta.id]);
  const aberta = await sessaoAberta(c, conta.id);
  if (aberta) falha(`Caixa "${conta.nome}" já está aberto (sessão #${aberta}).`);
  const [i]: any = await c.query(
    "INSERT INTO fin_caixa_sessoes (empresa_id, conta_financeira_id, operador_id, aberto_em, valor_abertura, status) VALUES (?, ?, ?, NOW(), ?, 'aberto')",
    [empresaDe(s), conta.id, usuarioDe(s), new Decimal(d.valor_abertura).toFixed(2)],
  );
  await auditar(c, s, req, 'fin_caixa_sessoes', i.insertId, 'abrir', null, d);
  return Number(i.insertId);
}

export type Contagem = { forma_pagamento_id?: number | null; forma: string; valor: string };

/**
 * Fechamento por espécie: esperado (saldo da espécie na conta) × contado. Só a diferença do dinheiro vira lançamento em
 * Quebra de caixa; nas outras espécies e nos comprovantes de cartão (× vendas no cartão da sessão) ela fica registrada.
 * Contagem sem forma_pagamento_id (cédulas, moedas) é dinheiro.
 */
export async function fecharCaixa(c: Db, s: SessionData, req: Request | null, id: number, contagem: Contagem[], cartao: { quantidade: number; valor: string } | null = null) {
  await exigir(s, 'movimentar');
  const empresa = empresaDe(s);
  const sessao = await sessaoTravada(c, s, id);
  const hoje = await hojeSql(c);
  const linhas = new Map<number, { forma_pagamento_id: number | null; forma: string; esperado: Decimal; contado: Decimal }>();
  for (const e of await saldosEspecie(c, sessao.conta_financeira_id, hoje)) {
    linhas.set(e.forma_pagamento_id ?? 0, { forma_pagamento_id: e.forma_pagamento_id, forma: e.especie, esperado: new Decimal(e.saldo), contado: new Decimal(0) });
  }
  for (const x of contagem) {
    const esp = await especieDe(c, empresa, x.forma_pagamento_id);
    if (!linhas.has(esp.id ?? 0)) linhas.set(esp.id ?? 0, { forma_pagamento_id: esp.id, forma: esp.nome, esperado: new Decimal(0), contado: new Decimal(0) });
    const l = linhas.get(esp.id ?? 0)!;
    l.contado = l.contado.plus(x.valor);
  }
  const especies = [...linhas.values()];
  const esperado = especies.reduce((a, x) => a.plus(x.esperado), new Decimal(0));
  const contado = especies.reduce((a, x) => a.plus(x.contado), new Decimal(0));
  const dinheiro = linhas.get(0)!;
  const quebra = dinheiro.contado.minus(dinheiro.esperado);
  if (!quebra.isZero()) {
    const p = await parametros(c, empresa);
    const [[op]]: any = await c.query("SELECT COALESCE(NULLIF(nome, ''), login) AS nome FROM sys_usuarios WHERE id = ?", [sessao.operador_id]);
    await lancarDireto(c, s, req, {
      conta_financeira_id: sessao.conta_financeira_id, data: hoje, tipo: quebra.gt(0) ? 'entrada' : 'saida', valor: quebra.abs().toFixed(2),
      historico: `Quebra de caixa (Dinheiro): sessão #${id}, operador ${op?.nome ?? sessao.operador_id ?? '?'}`, documento: `CX-${id}`,
      plano_conta_id: contaParam(p, 'conta_quebra_caixa_id', 'Quebra de caixa'),
      centro_custo_id: Number(p.centro_custo_padrao_id) || falha('Configure o centro de custo padrão em Parâmetros.'),
    }, { origem: 'caixa', natureza: 'quebra_caixa', caixaSessaoId: id });
  }
  // Gravado em contagem: uma linha por espécie (valor = contado) e a conferência do cartão
  const registro: any[] = especies.map((x) => ({
    forma_pagamento_id: x.forma_pagamento_id, forma: x.forma, esperado: x.esperado.toFixed(2), valor: x.contado.toFixed(2), diferenca: x.contado.minus(x.esperado).toFixed(2),
  }));
  const reg = await cartaoDaSessao(c, id);
  if (cartao || reg.quantidade > 0) {
    const cv = new Decimal(cartao?.valor ?? 0);
    registro.push({
      cartao: true, forma: 'Comprovantes de cartão', quantidade: cartao?.quantidade ?? 0, quantidade_registrada: reg.quantidade,
      esperado: reg.valor, valor: cv.toFixed(2), diferenca: cv.minus(reg.valor).toFixed(2),
    });
  }
  const diferenca = contado.minus(esperado);
  await c.query("UPDATE fin_caixa_sessoes SET status = 'fechado', fechado_em = NOW(), fechado_por = ?, valor_esperado = ?, valor_contado = ?, diferenca = ?, contagem = ? WHERE id = ?", [
    usuarioDe(s), esperado.toFixed(2), contado.toFixed(2), diferenca.toFixed(2), JSON.stringify(registro), id,
  ]);
  const resultado = { esperado: esperado.toFixed(2), contado: contado.toFixed(2), diferenca: diferenca.toFixed(2), quebra: quebra.toFixed(2), especies: registro };
  await auditar(c, s, req, 'fin_caixa_sessoes', id, 'fechar', null, resultado);
  return resultado;
}

// ---------------------------------------------------------------- computador de caixa (terminal)

/** Token do navegador (cabeçalho X-Terminal, 64 hex) → SHA-256 gravado em fin_caixa_terminais */
const hashTerminal = (req: Request) => {
  const t = String(req.headers['x-terminal'] || '');
  return /^[0-9a-f]{64}$/.test(t) ? createHash('sha256').update(t).digest('hex') : null;
};

/** Computador de caixa desta requisição: { id, nome, conta_financeira_id, conta_nome } ou null */
export async function terminalDe(db: Db, s: SessionData, req: Request): Promise<any | null> {
  const hash = hashTerminal(req);
  if (!hash) return null;
  const [[t]]: any = await db.query(
    `SELECT t.id, t.nome, t.conta_financeira_id, cf.nome AS conta_nome FROM fin_caixa_terminais t JOIN fin_contas_financeiras cf ON cf.id = t.conta_financeira_id
      WHERE t.empresa_id = ? AND t.token_hash = ? AND t.ativo = 1`,
    [empresaDe(s), hash],
  );
  return t ?? null;
}

/**
 * Operador de caixa: tudo que mexe em dinheiro vai para o caixa do computador. Abertura e baixas recebem a conta do
 * terminal (a que vier da tela é trocada); suprimento, sangria e fechamento só na sessão desse caixa; a lista de
 * sessões só desse caixa. Computador sem caixa vinculado não abre nem recebe.
 */
export async function travarNoCaixa(req: Request, s: SessionData) {
  const p = req.path;
  const baixa = req.method === 'POST' && /^\/receber\/(parcelas\/\d+\/baixas|baixas\/lote)$/.test(p);
  const abrir = req.method === 'POST' && p === '/caixa/sessoes';
  const sessao = req.method === 'POST' ? /^\/caixa\/sessoes\/(\d+)\/(suprimento|sangria|fechar)$/.exec(p) : null;
  const lista = req.method === 'GET' && p === '/caixa/sessoes';
  if (!baixa && !abrir && !sessao && !lista) return;
  const t = await terminalDe(pool, s, req);
  if (lista) return void (req.query.conta = String(t?.conta_financeira_id ?? -1));
  if (!t) falha('Este computador não está vinculado a um caixa. Peça ao administrador para vincular (tela Caixa).', 403);
  if (sessao) {
    const [[x]]: any = await pool.query('SELECT conta_financeira_id FROM fin_caixa_sessoes WHERE id = ? AND empresa_id = ?', [sessao[1], empresaDe(s)]);
    if (x && Number(x.conta_financeira_id) !== Number(t.conta_financeira_id)) falha(`Esta sessão não é do caixa deste computador (${t.conta_nome}).`, 403);
    return;
  }
  if (baixa && req.body?.usar_credito) return; // uso de crédito não passa por conta
  req.body = { ...(req.body ?? {}), conta_financeira_id: Number(t.conta_financeira_id) };
}

export function createCaixaRouter() {
  const r = Router();

  /** Caixa deste computador (null = computador comum) */
  r.get('/caixa/terminal', rota(async (req, _res, s) => {
    const t = await terminalDe(pool, s, req);
    if (!t) return { terminal: null };
    // Situação do caixa para o rodapé: sessão aberta (se houver)
    const [[x]]: any = await pool.query(
      `SELECT x.id, x.aberto_em, COALESCE(NULLIF(u.nome, ''), u.login) AS operador FROM fin_caixa_sessoes x LEFT JOIN sys_usuarios u ON u.id = x.operador_id
        WHERE x.conta_financeira_id = ? AND x.status = 'aberto' ORDER BY x.id DESC LIMIT 1`,
      [t.conta_financeira_id],
    );
    return { terminal: { ...t, sessao: x ?? null } };
  }));

  /** Vincula (ou desvincula, com conta null) este computador a um caixa: só administrador */
  r.put('/caixa/terminal', rota(async (req, _res, s) => {
    if (!ehAdmin(s)) falha('Só administradores vinculam computadores a um caixa.', 403);
    const d = validar(z.object({ conta_financeira_id: idZ.nullable(), nome: textoZ(60) }), req.body);
    const hash = hashTerminal(req) ?? falha('Navegador sem identificação de computador: recarregue a página.');
    return transacao(async (c) => {
      const antes = await terminalDe(c, s, req);
      if (d.conta_financeira_id == null) {
        await c.query('UPDATE fin_caixa_terminais SET ativo = 0, usuario_id = ? WHERE empresa_id = ? AND token_hash = ?', [usuarioDe(s), empresaDe(s), hash]);
      } else {
        const conta = await contaDoUsuario(c, s, d.conta_financeira_id);
        if (conta.tipo !== 'caixa') falha(`"${conta.nome}" não é uma conta do tipo caixa.`);
        await c.query(
          `INSERT INTO fin_caixa_terminais (empresa_id, token_hash, nome, conta_financeira_id, ativo, usuario_id) VALUES (?, ?, ?, ?, 1, ?)
           ON DUPLICATE KEY UPDATE nome = VALUES(nome), conta_financeira_id = VALUES(conta_financeira_id), ativo = 1, usuario_id = VALUES(usuario_id)`,
          [empresaDe(s), hash, d.nome ?? null, conta.id, usuarioDe(s)],
        );
      }
      const depois = await terminalDe(c, s, req);
      await auditar(c, s, req, 'fin_caixa_terminais', depois?.id ?? antes?.id ?? 0, d.conta_financeira_id == null ? 'desvincular' : 'vincular', antes, depois);
      return { terminal: depois };
    });
  }));

  /** Extrato da conta (ou de todas as visíveis) com saldo anterior e saldo linha a linha */
  r.get('/movimentos', rota(async (req, _res, s) => {
    const empresa = empresaDe(s);
    const hoje = await hojeSql(pool);
    const de = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.de)) ? String(req.query.de) : `${hoje.slice(0, 8)}01`;
    const ate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.ate)) ? String(req.query.ate) : hoje;
    const conta = Number(req.query.conta) || null;
    if (conta) await contaDoUsuario(pool, s, conta);
    const f = await filtroContas(s);
    const filtroConta = conta ? 'AND cf.id = ?' : '';
    const [[ant]]: any = await pool.query(
      `SELECT COALESCE(SUM(cf.saldo_inicial), 0) + COALESCE((SELECT SUM(IF(m.tipo = 'entrada', m.valor, -m.valor)) FROM fin_movimentos m JOIN fin_contas_financeiras cf ON cf.id = m.conta_financeira_id
                                                     WHERE cf.empresa_id = ? AND m.data < ? AND ${f.sql} ${filtroConta}), 0) AS saldo
         FROM fin_contas_financeiras cf WHERE cf.empresa_id = ? AND ${f.sql} ${filtroConta}`,
      [empresa, de, ...f.params, ...(conta ? [conta] : []), empresa, ...f.params, ...(conta ? [conta] : [])],
    );
    const [linhas]: any = await pool.query(
      `SELECT m.id, m.data, m.tipo, m.valor, m.historico, m.documento, m.origem, m.transferencia_id, m.caixa_sessao_id, m.estorno_de_id, m.conciliado_em,
              m.conta_financeira_id, cf.nome AS conta_nome, u.login AS usuario_login, pe.nome AS pessoa_nome,
              EXISTS (SELECT 1 FROM fin_movimentos e WHERE e.estorno_de_id = m.id) AS estornado,
              (SELECT GROUP_CONCAT(DISTINCT CONCAT(pc.codigo, ' ', pc.descricao) SEPARATOR ' · ') FROM fin_lancamentos l JOIN fin_plano_contas pc ON pc.id = l.plano_conta_id WHERE l.movimento_id = m.id) AS classificacao
         FROM fin_movimentos m JOIN fin_contas_financeiras cf ON cf.id = m.conta_financeira_id LEFT JOIN sys_usuarios u ON u.id = m.usuario_id ${MOV_PESSOA}
        WHERE m.empresa_id = ? AND m.data BETWEEN ? AND ? AND ${f.sql} ${filtroConta}
        ORDER BY m.data, m.id LIMIT 5000`,
      [empresa, de, ate, ...f.params, ...(conta ? [conta] : [])],
    );
    let saldo = new Decimal(ant.saldo);
    const saldoAnterior = saldo.toFixed(2);
    const comSaldo = linhas.map((l: any) => {
      saldo = l.tipo === 'entrada' ? saldo.plus(l.valor) : saldo.minus(l.valor);
      return { ...l, estornado: !!Number(l.estornado), saldo: saldo.toFixed(2) };
    });
    return { de, ate, saldo_anterior: saldoAnterior, saldo_final: saldo.toFixed(2), linhas: comSaldo };
  }));

  r.post('/movimentos', rota(async (req, res, s) => {
    const d = validar(schemaDireto, req.body);
    const id = await transacao((c) => lancarDireto(c, s, req, d));
    res.status(201);
    return { id };
  }));

  r.post('/movimentos/:id/estornar', rota(async (req, _res, s) => {
    const motivo = String(req.body?.motivo ?? '').trim();
    if (!motivo) falha('Informe o motivo do estorno.');
    return transacao((c) => estornarMovimento(c, s, req, Number(req.params.id), motivo.slice(0, 200)));
  }));

  r.post('/transferencias', rota(async (req, res, s) => {
    const d = validar(schemaTransferencia, req.body);
    const id = await transacao((c) => transferir(c, s, req, d));
    res.status(201);
    return { id };
  }));

  // ---------------------------------------------------------------- caixa

  r.get('/caixa/sessoes', rota(async (req, _res, s) => {
    const f = await filtroContas(s);
    const conta = Number(req.query.conta) || null;
    const [l]: any = await pool.query(
      `SELECT x.*, cf.nome AS conta_nome, COALESCE(NULLIF(uo.nome, ''), uo.login) AS operador_nome, COALESCE(NULLIF(uf.nome, ''), uf.login) AS fechado_por_nome,
              IF(x.status = 'aberto', cf.saldo_inicial + COALESCE((SELECT SUM(IF(m.tipo = 'entrada', m.valor, -m.valor)) FROM fin_movimentos m WHERE m.conta_financeira_id = cf.id), 0), NULL) AS saldo_atual
         FROM fin_caixa_sessoes x JOIN fin_contas_financeiras cf ON cf.id = x.conta_financeira_id
         LEFT JOIN sys_usuarios uo ON uo.id = x.operador_id LEFT JOIN sys_usuarios uf ON uf.id = x.fechado_por
        WHERE x.empresa_id = ? AND ${f.sql} ${conta ? 'AND cf.id = ?' : ''}
        ORDER BY x.status = 'aberto' DESC, x.aberto_em DESC LIMIT 500`,
      [empresaDe(s), ...f.params, ...(conta ? [conta] : [])],
    );
    return l;
  }));

  r.get('/caixa/sessoes/:id', rota(async (req, _res, s) => {
    const [[x]]: any = await pool.query('SELECT * FROM fin_caixa_sessoes WHERE id = ? AND empresa_id = ?', [req.params.id, empresaDe(s)]);
    if (!x) falha('Sessão de caixa não encontrada.', 404);
    await contaDoUsuario(pool, s, x.conta_financeira_id);
    const [movimentos]: any = await pool.query(
      `SELECT m.id, m.data, m.tipo, m.valor, m.historico, m.origem, m.criado_em, u.login AS usuario_login, ${ESPECIE_SQL} AS forma_pagamento_id,
              IF(fp.id IS NULL OR fp.tipo = 'dinheiro', 'Dinheiro', fp.nome) AS especie
         FROM fin_movimentos m LEFT JOIN sys_usuarios u ON u.id = m.usuario_id LEFT JOIN fin_formas_pagamento fp ON fp.id = m.forma_pagamento_id
        WHERE m.caixa_sessao_id = ? ORDER BY m.id`,
      [x.id],
    );
    const hoje = await hojeSql(pool);
    const saldo = await saldoEm(pool, x.conta_financeira_id, hoje);
    // Espécies: saldo atual de cada uma (sessão aberta) e vendas no cartão da sessão (conferência dos comprovantes)
    const especies = x.status === 'aberto' ? await saldosEspecie(pool, x.conta_financeira_id, hoje) : null;
    const cartao = await cartaoDaSessao(pool, x.id);
    // Saldo do caixa na abertura: saldo inicial da conta + movimentos gravados até a abertura, fora desta sessão.
    // Depois, saldo corrido linha a linha; o final = abertura + entradas − saídas da sessão.
    const [[ab]]: any = await pool.query(
      `SELECT cf.saldo_inicial + COALESCE((SELECT SUM(IF(m.tipo = 'entrada', m.valor, -m.valor)) FROM fin_movimentos m
                                            WHERE m.conta_financeira_id = cf.id AND m.criado_em <= ? AND (m.caixa_sessao_id IS NULL OR m.caixa_sessao_id <> ?)), 0) AS saldo
         FROM fin_contas_financeiras cf WHERE cf.id = ?`,
      [x.aberto_em, x.id, x.conta_financeira_id],
    );
    let corrido = new Decimal(ab.saldo);
    const comSaldo = movimentos.map((m: any) => {
      corrido = m.tipo === 'entrada' ? corrido.plus(m.valor) : corrido.minus(m.valor);
      return { ...m, saldo: corrido.toFixed(2) };
    });
    // Saldo final por espécie, pela mesma regra: abertura de cada espécie (o dinheiro fica com o resto, saldo inicial
    // incluído) + movimentos da sessão. Dinheiro primeiro; as outras só com saldo.
    const [abEsp]: any = await pool.query(
      `SELECT k, MAX(nome) AS nome, SUM(v) AS saldo FROM (
         SELECT ${ESPECIE_SQL} AS k, fp.nome, IF(m.tipo = 'entrada', m.valor, -m.valor) AS v
           FROM fin_movimentos m LEFT JOIN fin_formas_pagamento fp ON fp.id = m.forma_pagamento_id
          WHERE m.conta_financeira_id = ? AND m.criado_em <= ? AND (m.caixa_sessao_id IS NULL OR m.caixa_sessao_id <> ?)) t
        WHERE k IS NOT NULL GROUP BY k`,
      [x.conta_financeira_id, x.aberto_em, x.id],
    );
    const porEspecie = new Map<number, { forma_pagamento_id: number | null; especie: string; saldo: Decimal }>();
    const somarEsp = (k: number | null, nome: string, v: Decimal) => {
      const e = porEspecie.get(k ?? 0) ?? { forma_pagamento_id: k, especie: nome, saldo: new Decimal(0) };
      porEspecie.set(k ?? 0, { ...e, saldo: e.saldo.plus(v) });
    };
    const outrasAbertura = abEsp.reduce((a: Decimal, e: any) => a.plus(e.saldo), new Decimal(0));
    somarEsp(null, 'Dinheiro', new Decimal(ab.saldo).minus(outrasAbertura));
    for (const e of abEsp) somarEsp(Number(e.k), e.nome, new Decimal(e.saldo));
    for (const m of movimentos) somarEsp(m.forma_pagamento_id == null ? null : Number(m.forma_pagamento_id), m.especie, new Decimal(m.tipo === 'entrada' ? m.valor : -m.valor));
    const saldoEspecies = [...porEspecie.values()]
      .filter((e) => e.forma_pagamento_id == null || !e.saldo.isZero())
      .sort((a, b) => (a.forma_pagamento_id == null ? -1 : b.forma_pagamento_id == null ? 1 : a.especie.localeCompare(b.especie)))
      .map((e) => ({ ...e, saldo: e.saldo.toFixed(2) }));
    return {
      ...x, movimentos: comSaldo, especies, cartao, saldo_atual: saldo.toFixed(2), saldo_abertura: new Decimal(ab.saldo).toFixed(2), saldo_final: corrido.toFixed(2),
      saldo_final_especies: saldoEspecies,
    };
  }));

  /** Abertura: { conta_financeira_id, valor_abertura } — o troco contado na abertura */
  r.post('/caixa/sessoes', rota(async (req, res, s) => {
    const d = validar(z.object({ conta_financeira_id: idZ, valor_abertura: valorZ }), req.body);
    const id = await transacao((c) => abrirCaixa(c, s, req, d));
    res.status(201);
    return { id };
  }));

  /** Suprimento (outra conta → caixa) e sangria (caixa → outra conta): transferência hoje, ligada à sessão */
  for (const acao of ['suprimento', 'sangria'] as const) {
    r.post(`/caixa/sessoes/:id/${acao}`, rota(async (req, res, s) => {
      const d = validar(z.object({ conta_id: idZ, valor: dinheiroZ, historico: textoZ(255), forma_pagamento_id: idZ.nullish() }), req.body);
      const id = await transacao(async (c) => {
        const sessao = await sessaoTravada(c, s, Number(req.params.id));
        const caixa = sessao.conta_financeira_id;
        const hist = d.historico ?? `${acao === 'suprimento' ? 'Suprimento' : 'Sangria'} do caixa (sessão #${sessao.id})`;
        return transferir(c, s, req, {
          conta_origem_id: acao === 'suprimento' ? d.conta_id : caixa, conta_destino_id: acao === 'suprimento' ? caixa : d.conta_id,
          data: await hojeSql(c), valor: d.valor, historico: hist, forma_pagamento_id: acao === 'sangria' ? d.forma_pagamento_id : null,
        });
      });
      res.status(201);
      return { transferencia_id: id };
    }));
  }

  /** Fechamento: { contagem: [{ forma, valor }] } */
  r.post('/caixa/sessoes/:id/fechar', rota(async (req, _res, s) => {
    const d = validar(z.object({
      contagem: z.array(z.object({ forma_pagamento_id: idZ.nullish(), forma: z.string().trim().min(1).max(60), valor: valorZ })).max(30),
      cartao: z.object({ quantidade: z.coerce.number().int().min(0).max(9999), valor: valorZ }).nullish(),
    }), req.body);
    return transacao((c) => fecharCaixa(c, s, req, Number(req.params.id), d.contagem, d.cartao ?? null));
  }));

  return r;
}

