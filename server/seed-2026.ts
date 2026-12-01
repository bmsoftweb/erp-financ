/**
 * Seed do grupo 0 (empresas 0, 5 e 6) com o ano de 2026, dia útil a dia útil, pelos mesmos serviços das telas:
 * títulos, baixas (em dia, antecipadas, atrasadas, parciais, com pago a mais e uso de crédito), estornos, lotes,
 * cartão e antecipação, Pix pelo evento do PSP, compensações, renegociações, caixa (abertura, suprimento, sangria,
 * fechamento com quebra), lançamentos diretos, transferências, aplicação e régua de cobrança (COBRANCA_SIMULAR=1).
 * O relógio do MySQL anda junto (SET timestamp em cada conexão): NOW()/CURDATE() são o dia simulado.
 *
 *   npx tsx --env-file=.env server/seed-2026.ts            (retoma do dia seguinte ao último título SD…)
 *
 * Não grava em ban_/cad_/ven_/com_: conciliação (extrato do BM-Bancos), boletos (ban_boletos) e anexos (Vercel Blob)
 * ficam de fora. Documentos do seed começam com "SD" (renegociação: observações "SD: …").
 */
import Decimal from 'decimal.js';
import { masterPool as pool, transacao } from './db.js';
import type { SessionData } from './session.js';
import { parametros, type Db } from './comum.js';
import { semearEmpresa } from './semente.js';
import { criarTitulo } from './titulos.js';
import { baixar, baixarLote, entradaDe, estornar, validarBaixa } from './baixas.js';
import { abrirCaixa, fecharCaixa, lancarDireto, saldoEm, estornarMovimento, sessaoAberta, transferir } from './caixa.js';
import { calcularRenegociacao, compensar, renegociar } from './acordos.js';
import { antecipar, registrarTransacao } from './cartao.js';
import { receberEvento } from './recebimento.js';
import { enviarPendentes, rodarRegua } from './cobranca.js';
import { totalDoDia } from './calculo.js';
import { distribuir } from './rateio.js';

process.env.COBRANCA_SIMULAR = '1';

const EMPRESAS = [{ id: 0, escala: 1 }, { id: 5, escala: 0.8 }, { id: 6, escala: 0.7 }];
const INICIO = '2026-01-02';
const FIM = process.env.SEED_ATE || '2026-11-24';
const ADMIN = 3;
const OPERADOR = 4;
const CLIENTES = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27];
// Fornecedores que também compram (9, 10, 11, 12) entram na compensação
const COMPRAS: [pessoa: number, contas: [string, number][], peso: number][] = [
  [9, [['3.1.01', 100]], 30], [10, [['3.1.01', 90], ['3.1.02', 10]], 30], [11, [['3.1.02', 100]], 12],
  [12, [['4.1.03', 100]], 12], [15, [['4.3.02', 100]], 8], [49, [['4.3.04', 100]], 8],
];
const SEED = "(t.numero_documento LIKE 'SD%' OR t.numero_documento LIKE 'NSU SD%' OR t.observacoes LIKE 'SD:%')";

// ------------------------------------------------------------------ relógio simulado

let relogio = 0;
(pool as any).pool.on('acquire', (conn: any) => {
  relogio += 1;
  conn.query('SET timestamp = ?', [relogio]);
});
const epoch = (d: string, h: number, m = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), h + 3, m) / 1000;
const as = (d: string, h: number, m = 0) => { relogio = Math.max(relogio, epoch(d, h, m)); };

// ------------------------------------------------------------------ apoio

let semente = 20260101;
const rnd = () => { semente = (semente + 0x6d2b79f5) | 0; let t = Math.imul(semente ^ (semente >>> 15), 1 | semente); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const entre = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const dinheiro = (a: number, b: number) => new Decimal(a + rnd() * (b - a)).toDecimalPlaces(2).toFixed(2);
const escolher = <T,>(l: T[]) => l[Math.floor(rnd() * l.length)];
const pesado = <T,>(l: [T, number][]) => { let x = rnd() * l.reduce((a, [, p]) => a + p, 0); for (const [v, p] of l) if ((x -= p) <= 0) return v; return l[0][0]; };
/** Sorte fixa da parcela (o destino dela não muda de um dia para o outro) */
const sorte = (id: number, sal: number) => { let x = (Math.imul(id, 2654435761) + sal * 40503) >>> 0; x ^= x >>> 15; x = Math.imul(x, 2246822519) >>> 0; x ^= x >>> 13; return (x % 10000) / 10000; };
// Math.random: txid e E2E não podem repetir quando o seed é retomado
const alnum = (n: number) => Array.from({ length: n }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 36)]).join('');

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const somar = (d: string, n: number) => iso(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) + n * 86400000);
const diaSemana = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const util = (d: string) => diaSemana(d) % 6 !== 0;
const proximoUtil = (d: string, passo = 1) => { let x = somar(d, passo); while (!util(x)) x = somar(x, passo); return x; };
const fimDoMes = (d: string) => iso(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0));

const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p))[0] as any[];
const sessao = (empresa: number, usuario = ADMIN): SessionData => ({ isLoggedIn: true, empresaId: empresa, userId: usuario, userName: 'seed', role: 'admin' });

const erros = new Map<string, { n: number; ex: string }>();
let dia = '';
async function tx<T>(nome: string, fn: (c: Db) => Promise<T>): Promise<T | null> {
  for (let t = 0; ; t++) {
    try {
      return await transacao(fn);
    } catch (e: any) {
      if ((e?.code === 'ER_LOCK_DEADLOCK' || e?.code === 'ER_LOCK_WAIT_TIMEOUT') && t < 4) continue;
      const x = erros.get(nome) ?? { n: 0, ex: '' };
      erros.set(nome, { n: x.n + 1, ex: x.ex || `${dia}: ${e?.message ?? e}` });
      return null;
    }
  }
}

// ------------------------------------------------------------------ cadastros

interface Cfg {
  e: number; escala: number; s: SessionData; sCaixa: SessionData;
  caixa: number; bb: number; itau: number; aplic: number; cielo: number; stone: number;
  plano: Map<string, number>; centro: Map<string, number>; forma: Map<string, number>;
  seq: number; params: any;
}

async function conta(e: number, nome: string, tipo: string, saldo: string) {
  await q('INSERT IGNORE INTO fin_contas_financeiras SET ?', [{ empresa_id: e, tipo, nome, saldo_inicial: saldo, data_saldo_inicial: '2026-01-01', usuario_id: ADMIN }]);
  return Number((await q('SELECT id FROM fin_contas_financeiras WHERE empresa_id = ? AND nome = ?', [e, nome]))[0].id);
}

async function preparar(e: number, escala: number): Promise<Cfg> {
  as(INICIO, 7, 0);
  await transacao((c) => semearEmpresa(c, e, ADMIN));
  const k = (v: number) => new Decimal(v * escala).toFixed(2);
  const caixa = await conta(e, e === 0 ? 'Caixa Loja' : 'Caixa', 'caixa', '0.00');
  const bb = await conta(e, 'Banco do Brasil', 'banco', k(60000));
  const itau = await conta(e, 'Itaú', 'banco', k(25000));
  const aplic = await conta(e, 'Aplicação CDB', 'aplicacao', k(100000));
  const cielo = await conta(e, 'Cielo', 'adquirente', '0.00');
  const stone = await conta(e, 'Stone', 'adquirente', '0.00');
  for (const u of [ADMIN, OPERADOR]) await q('INSERT IGNORE INTO fin_conta_financeira_usuarios SET ?', [{ conta_financeira_id: caixa, usuario_id: u }]);

  // Formas sem conta: onde o dinheiro cai
  for (const [nome, id] of [['PIX', bb], ['Boleto', bb], ['Depósito bancário', bb], ['Cheque', bb], ['Transferência', itau], ['Dinheiro', caixa]] as const) {
    await q('UPDATE fin_formas_pagamento SET conta_financeira_id = ? WHERE empresa_id = ? AND nome = ? AND conta_financeira_id IS NULL', [id, e, nome]);
  }
  await q("UPDATE fin_formas_pagamento SET gera_recebivel_adquirente = 1 WHERE empresa_id = ? AND tipo IN ('cartao_credito','cartao_debito')", [e]);

  // Contas do plano que o seed usa e o padrão não tem
  const plano0 = new Map<string, number>((await q('SELECT codigo, id FROM fin_plano_contas WHERE empresa_id = ?', [e])).map((x) => [x.codigo, Number(x.id)]));
  for (const [codigo, descricao] of [['4.1.05', 'Sistemas e software'], ['4.1.06', 'Contabilidade'], ['4.2.03', 'Benefícios'], ['4.3.03', 'Fretes sobre vendas'], ['4.3.04', 'Combustíveis']]) {
    if (!plano0.has(codigo)) await q('INSERT INTO fin_plano_contas SET ?', [{ empresa_id: e, codigo, descricao, tipo: 'despesa', pai_id: plano0.get(codigo.slice(0, 3)), analitica: 1, usuario_id: ADMIN }]);
  }
  const plano = new Map<string, number>((await q('SELECT codigo, id FROM fin_plano_contas WHERE empresa_id = ?', [e])).map((x) => [x.codigo, Number(x.id)]));
  const centro = new Map<string, number>((await q('SELECT codigo, id FROM fin_centros_custo WHERE empresa_id = ?', [e])).map((x) => [x.codigo, Number(x.id)]));
  const forma = new Map<string, number>((await q('SELECT nome, id FROM fin_formas_pagamento WHERE empresa_id = ?', [e])).map((x) => [x.nome, Number(x.id)]));

  // Taxas de cartão: débito e crédito de 1 a 12x por bandeira, nos dois adquirentes
  const [[ja]]: any = await pool.query('SELECT COUNT(*) n FROM fin_taxas_cartao WHERE empresa_id = ? AND adquirente_id IN (?, ?)', [e, cielo, stone]);
  if (!Number(ja.n)) {
    for (const [adq, base] of [[cielo, 0], [stone, -0.2]] as const) {
      for (const [bandeira, extra] of [['Visa', 0], ['Mastercard', 0], ['Elo', 0.3], ['Amex', 0.6], ['Hipercard', 0.4]] as const) {
        const linhas = [{ modalidade: 'debito', parcelas_de: 1, parcelas_ate: 1, taxa_pct: (1.39 + base + extra / 2).toFixed(4), dias_repasse: 1 }];
        for (let n = 1; n <= 12; n++) linhas.push({ modalidade: 'credito', parcelas_de: n, parcelas_ate: n, taxa_pct: (2.99 + base + extra + (n - 1) * 0.42).toFixed(4), dias_repasse: 30 });
        for (const l of linhas) await q('INSERT INTO fin_taxas_cartao SET ?', [{ empresa_id: e, adquirente_id: adq, bandeira, taxa_fixa: '0.00', ...l, usuario_id: ADMIN }]);
      }
    }
  }

  // Situação financeira de todas as pessoas do grupo (perfil, encargos próprios, opt-out)
  const pessoas = (await q('SELECT p.id FROM cad_pessoas p JOIN sys_empresas e ON e.grupo_id = p.grupo_id WHERE e.id = ? AND p.date_delete IS NULL', [e])).map((x) => Number(x.id));
  for (const id of pessoas) {
    await q('INSERT IGNORE INTO fin_pessoas_financeiro SET ?', [{
      empresa_id: e, pessoa_id: id, usuario_id: ADMIN,
      ...(id === 8 || id === 11 ? { multa_pct: '2.0000', juros_mes_pct: '1.5000', carencia_dias: 3 } : {}),
      ...(id === 20 || id === 25 ? { optout_email: 1 } : {}), ...(id === 23 ? { optout_whatsapp: 1 } : {}),
      ...(id === 9 || id === 10 ? { perfil_cobranca: 'fornecedor' } : {}),
    }]);
  }

  // Recorrências (projeção do fluxo) com rateio
  const [[temRec]]: any = await pool.query('SELECT COUNT(*) n FROM fin_recorrencias WHERE empresa_id = ?', [e]);
  if (!Number(temRec.n)) {
    const recs: [tipo: string, pessoa: number, desc: string, valor: number, dia: number, forma: string, rateio: [string, string, number][]][] = [
      ['pagar', 13, 'Aluguel da loja', 4500, 10, 'Boleto', [['4.1.01', '3', 60], ['4.1.01', '1', 40]]],
      ['pagar', 5, 'Sistema ERP (BMsoft)', 389.9, 15, 'Boleto', [['4.1.05', '1', 100]]],
      ['pagar', 14, 'Honorários contábeis', 1250, 10, 'PIX', [['4.1.06', '1', 100]]],
      ['pagar', 49, 'Combustível da frota (fatura)', 1800, 20, 'Boleto', [['4.3.04', '2', 100]]],
      ['pagar', 11, 'Frete mensal de entregas', 2200, 25, 'Boleto', [['4.3.03', '2', 100]]],
      ['pagar', 12, 'Material de escritório (contrato)', 320, 5, 'PIX', [['4.1.03', '1', 100]]],
      ['receber', 8, 'Contrato de manutenção (Alfa)', 1500, 10, 'Boleto', [['1.1.02', '2', 100]]],
    ];
    for (const [tipo, pessoa, descricao, valor, dia, f, rateio] of recs) {
      const [r]: any = await pool.query('INSERT INTO fin_recorrencias SET ?', [{
        empresa_id: e, tipo, pessoa_id: pessoa, descricao, valor: new Decimal(valor * escala).toFixed(2), dia_vencimento: dia, periodicidade: 'mensal',
        inicio: '2026-01-01', forma_pagamento_id: forma.get(f), conta_financeira_id: bb, usuario_id: ADMIN,
      }]);
      for (const [cod, cc, pct] of rateio) await q('INSERT INTO fin_recorrencia_rateios SET ?', [{ recorrencia_id: r.insertId, plano_conta_id: plano.get(cod), centro_custo_id: centro.get(cc), percentual: pct }]);
    }
  }

  // Regras de conciliação do extrato
  const [[temRegra]]: any = await pool.query('SELECT COUNT(*) n FROM fin_regras_conciliacao WHERE empresa_id = ?', [e]);
  if (!Number(temRegra.n)) {
    const regras: [nome: string, texto: string, sentido: string, conta: string, cc: string, pessoa: number | null, contaFin: number | null][] = [
      ['Tarifa de pacote', 'TARIFA', 'saida', '6.1.04', '1', null, null],
      ['Rendimento CDB', 'REND', 'entrada', '5.1.04', '1', null, aplic],
      ['IOF', 'IOF', 'saida', '6.1.07', '1', null, null],
      ['Aluguel', 'ALUGUEL', 'saida', '4.1.01', '3', 13, bb],
      ['Sistema BMsoft', 'BMSOFT', 'saida', '4.1.05', '1', 5, bb],
      ['Combustível', 'POSTO', 'saida', '4.3.04', '2', 49, null],
      ['Honorários contábeis', 'CONTAB', 'saida', '4.1.06', '1', 14, itau],
      ['Juros de aplicação', 'JUROS APLIC', 'entrada', '5.1.04', '1', null, aplic],
    ];
    for (const [i, [nome, texto, sentido, cod, cc, pessoa, contaFin]] of regras.entries()) {
      await q('INSERT INTO fin_regras_conciliacao SET ?', [{
        empresa_id: e, conta_financeira_id: contaFin, nome, campo: 'historico', operador: 'contem', texto, sentido,
        plano_conta_id: plano.get(cod), centro_custo_id: centro.get(cc), pessoa_id: pessoa, prioridade: (i + 1) * 10, usuario_id: ADMIN,
      }]);
    }
  }

  const [[n]]: any = await pool.query("SELECT COUNT(*) n FROM fin_receber_titulos WHERE empresa_id = ? AND numero_documento LIKE 'SD%'", [e]);
  const [[m]]: any = await pool.query("SELECT COUNT(*) n FROM fin_pagar_titulos WHERE empresa_id = ? AND numero_documento LIKE 'SD%'", [e]);
  return {
    e, escala, s: sessao(e), sCaixa: sessao(e, OPERADOR), caixa, bb, itau, aplic, cielo, stone, plano, centro, forma,
    seq: Number(n.n) + Number(m.n) + 1, params: await parametros(pool, e),
  };
}

// ------------------------------------------------------------------ operações

const doc = (c: Cfg, lado: 'R' | 'P') => `SD${c.e}-${lado}${String(c.seq++).padStart(5, '0')}`;
const ratear = (c: Cfg, l: [string, string, number][]) => l.map(([cod, cc, pct]) => ({ plano_conta_id: c.plano.get(cod)!, centro_custo_id: c.centro.get(cc)!, percentual: String(pct) }));
const rateioVenda = (c: Cfg) => ratear(c, pesado<[string, string, number][]>([
  [[['1.1.01', '3', 100]], 70], [[['1.1.02', '2', 100]], 15], [[['1.1.01', '3', 70], ['1.1.02', '2', 30]], 15],
]));

async function titulo(c: Cfg, lado: 'receber' | 'pagar', o: { pessoa: number; data: string; valor: string; parcelas: { venc: string; forma: string }[]; rateios: any[]; historico: string; origem?: string; documento?: string }) {
  const valores = distribuir(o.valor, o.parcelas.map(() => 1));
  const numero = o.documento ?? doc(c, lado === 'receber' ? 'R' : 'P');
  return tx(`titulo ${lado}`, (x) => criarTitulo(x, c.s, null, lado, {
    pessoa_id: o.pessoa, origem: o.origem ?? 'avulsa', numero_documento: numero, data_emissao: o.data, valor_total: o.valor, historico: o.historico,
    rateios: o.rateios, parcelas: o.parcelas.map((p, i) => ({ vencimento: p.venc, valor: valores[i], documento: `${numero}/${i + 1}`, forma_pagamento: p.forma })),
  }));
}

const parcelaDe = async (lado: 'receber' | 'pagar', id: number) =>
  (await q(`SELECT p.*, t.pessoa_id, t.origem, t.data_emissao FROM fin_${lado}_parcelas p JOIN fin_${lado}_titulos t ON t.id = p.titulo_id WHERE p.id = ?`, [id]))[0];
const totalDia = (c: Cfg, p: any, data: string) => totalDoDia(entradaDe(p, c.params, { data_pagamento: data }));
const parcelasDoTitulo = async (lado: 'receber' | 'pagar', tituloId: number) => (await q(`SELECT id FROM fin_${lado}_parcelas WHERE titulo_id = ? ORDER BY numero`, [tituloId])).map((x) => Number(x.id));

/** Pix: cobrança gravada como o gerarPix grava e o pagamento chegando pelo evento do PSP (mesma rotina do webhook) */
async function viaPix(c: Cfg, p: any, data: string, valor?: string) {
  const v = valor ?? totalDia(c, p, data);
  if (rnd() < 0.08) {
    // Cobrança anterior que venceu sem pagamento
    await q("INSERT INTO fin_pix_cobrancas SET ?, expira_em = DATE_SUB(NOW(), INTERVAL 1 HOUR)", [{
      empresa_id: c.e, parcela_id: p.id, conta_financeira_id: c.bb, txid: alnum(32), tipo: 'cob', valor: v, status: 'expirada',
      pix_emv: `00020126580014BR.GOV.BCB.PIX0136seed-${alnum(12)}5204000053039865406${v}5802BR6304`, vencimento: String(p.vencimento).slice(0, 10), usuario_id: ADMIN,
    }]);
  }
  const txid = alnum(32);
  await q('INSERT INTO fin_pix_cobrancas SET ?, expira_em = DATE_ADD(NOW(), INTERVAL 1 DAY)', [{
    empresa_id: c.e, parcela_id: p.id, conta_financeira_id: c.bb, txid, tipo: 'cob', valor: v,
    pix_emv: `00020126580014BR.GOV.BCB.PIX0136seed-${txid.slice(0, 12)}5204000053039865406${v}5802BR6304`, vencimento: String(p.vencimento).slice(0, 10),
    dados: JSON.stringify({ seed: true }), usuario_id: ADMIN,
  }]);
  const e2e = `E00000000${data.replace(/-/g, '')}${String(entre(8, 20)).padStart(2, '0')}${String(entre(0, 59)).padStart(2, '0')}${alnum(11)}`.slice(0, 32);
  const r: any = await receberEvento(c.s, 'pix.recebido', `pix:${e2e}`, { txid, valor: v, pagoEm: `${data}T${String(entre(8, 20)).padStart(2, '0')}:${String(entre(10, 59))}:00-03:00`, endToEndId: e2e, status: 'CONCLUIDA' });
  if (r.status !== 'processado') erros.set('pix', { n: (erros.get('pix')?.n ?? 0) + 1, ex: erros.get('pix')?.ex || `${dia}: ${r.erro}` });
}

/** Recebimento pela forma da parcela; pago a mais vira crédito do cliente e o crédito disponível é usado antes */
async function receber(c: Cfg, p: any, data: string, parcial = false) {
  const credito = Number((await q('SELECT saldo_credito_receber s FROM fin_pessoas_financeiro WHERE empresa_id = ? AND pessoa_id = ?', [c.e, p.pessoa_id]))[0]?.s ?? 0);
  if (!parcial && credito > 0 && rnd() < 0.6) {
    const total = new Decimal(totalDia(c, p, data));
    const usar = Decimal.min(total, credito).toFixed(2);
    const ok = await tx('usar crédito', (x) => baixar(x, c.s, null, 'receber', p.id, validarBaixa({ data_pagamento: data, valor_pago: usar, usar_credito: true, observacoes: 'Crédito do cliente' })));
    if (ok?.status === 'quitada') return;
    p = await parcelaDe('receber', p.id);
  }
  const valor = parcial ? new Decimal(p.saldo).times(0.3 + rnd() * 0.3).toDecimalPlaces(2).toFixed(2) : null;
  if (p.forma_pagamento === 'PIX') return viaPix(c, p, data, valor ?? undefined);
  const contaFin = p.forma_pagamento === 'Dinheiro' ? c.caixa : p.forma_pagamento === 'Transferência' ? c.itau : c.bb;
  const dataConta = p.forma_pagamento === 'Boleto' ? proximoUtil(data) : p.forma_pagamento === 'Cheque' ? proximoUtil(proximoUtil(data)) : data;
  const aMais = !parcial && rnd() < 0.08 ? new Decimal(totalDia(c, p, data)).plus(dinheiro(0.5, 25)).toFixed(2) : null;
  const b = await tx('receber', (x) => baixar(x, c.s, null, 'receber', p.id, validarBaixa({
    data_pagamento: data, data_conta: dataConta, conta_financeira_id: contaFin, valor_pago: valor ?? aMais, valor_tarifa: p.forma_pagamento === 'Boleto' ? '2.49' : null,
    observacoes: aMais ? 'Cliente pagou a mais: fica de crédito' : null,
  })));
  if (b && !aMais && rnd() < 0.015) {
    const motivo = p.forma_pagamento === 'Cheque' ? 'Cheque devolvido (alínea 11)' : 'Baixa lançada em duplicidade';
    await tx('estorno receber', (x) => estornar(x, c.s, null, 'receber', b.baixaId, motivo));
  }
}

async function pagar(c: Cfg, p: any, data: string) {
  const contaFin = rnd() < 0.2 ? c.itau : c.bb;
  const b = await tx('pagar', (x) => baixar(x, c.s, null, 'pagar', p.id, validarBaixa({ data_pagamento: data, conta_financeira_id: contaFin, valor_tarifa: rnd() < 0.1 ? '1.90' : null })));
  if (b && rnd() < 0.01) await tx('estorno pagar', (x) => estornar(x, c.s, null, 'pagar', b.baixaId, 'Pagamento devolvido pelo banco (dados do favorecido)'));
}

// ------------------------------------------------------------------ fases do dia

async function abrir(c: Cfg, d: string) {
  const aberta = await sessaoAberta(pool, c.caixa);
  const id = aberta ?? (await tx('abrir caixa', (x) => abrirCaixa(x, c.sCaixa, null, { conta_financeira_id: c.caixa, valor_abertura: '200.00' })));
  const saldo = await saldoEm(pool, c.caixa, d);
  if (id && saldo.lt(200)) {
    await tx('suprimento', (x) => transferir(x, c.sCaixa, null, { conta_origem_id: c.bb, conta_destino_id: c.caixa, data: d, valor: new Decimal(200).minus(saldo).toFixed(2), historico: `Suprimento do caixa (sessão #${id})` }));
  }
}

async function inicioDoMes(c: Cfg, d: string) {
  for (const [contaFin, valor] of [[c.bb, '59.90'], [c.itau, '42.50']] as const) {
    await tx('tarifa', (x) => lancarDireto(x, c.s, null, { conta_financeira_id: contaFin, data: d, tipo: 'saida', valor, historico: 'TARIFA PACOTE DE SERVICOS', documento: null, plano_conta_id: c.plano.get('6.1.04')!, centro_custo_id: c.centro.get('1')! }));
  }
  // Títulos do mês das recorrências (origem recorrente) e gerado_ate no fim do mês
  const recs = await q('SELECT * FROM fin_recorrencias WHERE empresa_id = ? AND ativo = 1 AND (gerado_ate IS NULL OR gerado_ate < ?)', [c.e, fimDoMes(d)]);
  for (const r of recs) {
    const rateios = (await q('SELECT plano_conta_id, centro_custo_id, percentual FROM fin_recorrencia_rateios WHERE recorrencia_id = ?', [r.id])).map((x) => ({ ...x, percentual: String(x.percentual) }));
    const venc = `${d.slice(0, 8)}${String(r.dia_vencimento).padStart(2, '0')}`;
    const forma = (await q('SELECT nome FROM fin_formas_pagamento WHERE id = ?', [r.forma_pagamento_id]))[0]?.nome ?? 'Boleto';
    await titulo(c, r.tipo, { pessoa: r.pessoa_id, data: d, valor: String(r.valor), parcelas: [{ venc: venc < d ? d : venc, forma }], rateios, historico: `${r.descricao} ${d.slice(5, 7)}/${d.slice(0, 4)}`, origem: 'recorrente' });
    await q('UPDATE fin_recorrencias SET gerado_ate = ? WHERE id = ?', [fimDoMes(d), r.id]);
  }
}

async function repasseAdquirentes(c: Cfg, d: string) {
  for (const adq of [c.cielo, c.stone]) {
    const saldo = await saldoEm(pool, adq, d);
    if (saldo.gt(0)) await tx('repasse', (x) => transferir(x, c.s, null, { conta_origem_id: adq, conta_destino_id: c.bb, data: d, valor: saldo.toFixed(2), historico: `REPASSE ${adq === c.cielo ? 'CIELO' : 'STONE'}` }));
  }
}

async function regua(c: Cfg) {
  await rodarRegua(c.e).catch((e) => erros.set('régua', { n: (erros.get('régua')?.n ?? 0) + 1, ex: `${dia}: ${e.message}` }));
  await enviarPendentes(c.e).catch((e) => erros.set('envio', { n: (erros.get('envio')?.n ?? 0) + 1, ex: `${dia}: ${e.message}` }));
  // Status que o webhook da Meta devolveria (entregue, lido, respondido)
  await q(`UPDATE fin_cobranca_envios SET status = CASE WHEN MOD(id, 10) < 5 THEN 'entregue' WHEN MOD(id, 10) < 8 THEN 'lido' ELSE 'respondido' END, status_em = NOW()
            WHERE empresa_id = ? AND canal = 'whatsapp' AND status = 'enviado' AND MOD(id, 10) < 9 AND enviado_em >= NOW() - INTERVAL 1 HOUR`, [c.e]);
}

/** Recebimentos do dia pelo destino de cada parcela */
async function liquidarReceber(c: Cfg, d: string) {
  const ps = await q(
    `SELECT p.*, t.pessoa_id, t.origem, DATEDIFF(?, p.vencimento) AS atraso FROM fin_receber_parcelas p JOIN fin_receber_titulos t ON t.id = p.titulo_id
      WHERE p.empresa_id = ? AND p.status IN ('aberta','parcial') AND ${SEED} AND p.vencimento <= ? ORDER BY p.vencimento, p.id`,
    [d, c.e, somar(d, 5)],
  );
  for (const p of ps) {
    const atraso = Number(p.atraso);
    if (p.origem === 'cartao_adquirente') {
      if (atraso >= 0) await tx('recebível cartão', (x) => baixar(x, c.s, null, 'receber', p.id, validarBaixa({ data_pagamento: d, conta_financeira_id: p.conta_financeira_id, valor_pago: p.saldo })));
      continue;
    }
    const h = sorte(p.id, 1);
    if (h < 0.5) { if (atraso >= 0) await receber(c, p, d); }
    else if (h < 0.6) { if (atraso >= -(1 + (p.id % 5))) await receber(c, p, d); }
    else if (h < 0.74) { if (atraso >= 3 + (p.id % 33)) await receber(c, p, d); }
    else if (h < 0.79) {
      if (p.status === 'aberta' && atraso >= 2) await receber(c, p, d, true);
      else if (p.status === 'parcial' && atraso >= 20) await receber(c, p, d);
    }
    // 0.79–0.93: renegociação; acima: inadimplente
  }
}

async function renegociacoes(c: Cfg, d: string, lado: 'receber' | 'pagar') {
  const [faixa, sal, dias] = lado === 'receber' ? [[0.79, 0.93], 1, 20] : [[0.88, 0.93], 2, 10];
  const ps = await q(
    `SELECT p.id, p.titulo_id FROM fin_${lado}_parcelas p JOIN fin_${lado}_titulos t ON t.id = p.titulo_id
      WHERE p.empresa_id = ? AND p.status IN ('aberta','parcial') AND ${SEED} AND t.origem <> 'cartao_adquirente' AND p.vencimento <= ?`,
    [c.e, somar(d, -dias)],
  );
  const porTitulo = new Map<number, number[]>();
  for (const p of ps) {
    const h = sorte(p.id, sal);
    if (h >= faixa[0] && h < faixa[1]) porTitulo.set(p.titulo_id, [...(porTitulo.get(p.titulo_id) ?? []), Number(p.id)]);
  }
  for (const ids of porTitulo.values()) {
    const dispensa = rnd() < 0.3;
    const sim = await calcularRenegociacao(pool, c.s, lado, ids, d, null, false).catch(() => null);
    if (!sim) continue;
    const valorDispensa = dispensa ? new Decimal(sim.encargos).div(2).toDecimalPlaces(2).toFixed(2) : null;
    const total = new Decimal(sim.total).minus(valorDispensa ?? 0);
    const n = total.gt(3000) ? entre(3, 6) : entre(2, 3);
    const valores = distribuir(total, Array(n).fill(1));
    await tx(`renegociação ${lado}`, (x) => renegociar(x, c.s, null, {
      tipo: lado, parcelas: ids, data: d, dispensa: valorDispensa && Number(valorDispensa) > 0 ? valorDispensa : null,
      motivo_dispensa: valorDispensa && Number(valorDispensa) > 0 ? 'Acordo comercial: metade dos encargos' : null,
      observacoes: `SD: acordo em ${n}x`, parcelas_novas: valores.map((v, i) => ({ vencimento: somar(d, 30 * (i + 1)), valor: v, forma_pagamento_id: c.forma.get(lado === 'receber' ? 'Boleto' : 'Boleto') })),
    }));
  }
}

/** Pagamentos: em dia (lote às terças e sextas), antecipados, atrasados; compensação às quartas */
async function liquidarPagar(c: Cfg, d: string) {
  const ps = await q(
    `SELECT p.*, t.pessoa_id, t.origem, DATEDIFF(?, p.vencimento) AS atraso FROM fin_pagar_parcelas p JOIN fin_pagar_titulos t ON t.id = p.titulo_id
      WHERE p.empresa_id = ? AND p.status IN ('aberta','parcial') AND ${SEED} AND p.vencimento <= ? ORDER BY p.vencimento, p.id`,
    [d, c.e, somar(d, 4)],
  );
  const lote: number[] = [];
  const diaLote = diaSemana(d) === 2 || diaSemana(d) === 5;
  for (const p of ps) {
    const atraso = Number(p.atraso);
    const h = p.origem === 'recorrente' ? 0 : sorte(p.id, 2);
    if (h < 0.7) {
      if (diaLote && atraso >= -3) lote.push(Number(p.id));
      else if (atraso >= 0) await pagar(c, p, d);
    } else if (h < 0.8) { if (atraso >= -(1 + (p.id % 3))) await pagar(c, p, d); }
    else if (h < 0.88) { if (atraso >= 2 + (p.id % 14)) await pagar(c, p, d); }
    else if (h >= 0.93) {
      // Fornecedor que também é cliente: compensa com o que ele deve; senão paga com 30 dias de atraso
      if (atraso >= 0 && diaSemana(d) === 3) {
        const r = (await q(
          `SELECT p.id FROM fin_receber_parcelas p JOIN fin_receber_titulos t ON t.id = p.titulo_id
            WHERE p.empresa_id = ? AND t.pessoa_id = ? AND p.status IN ('aberta','parcial') AND t.origem <> 'cartao_adquirente' AND ${SEED} ORDER BY p.vencimento LIMIT 1`,
          [c.e, p.pessoa_id],
        ))[0];
        if (r) await tx('compensação', (x) => compensar(x, c.s, null, { receber_parcela_id: r.id, pagar_parcela_id: p.id, data_pagamento: d, observacoes: 'Encontro de contas com o fornecedor' }));
        else if (atraso >= 30) await pagar(c, p, d);
      } else if (atraso >= 30) await pagar(c, p, d);
    }
  }
  if (lote.length) await tx('lote', (x) => baixarLote(x, c.s, null, 'pagar', { parcelas: lote, data_pagamento: d, conta_financeira_id: c.bb, observacoes: 'Pagamentos da semana' }));
}

async function vendas(c: Cfg, d: string) {
  const n = (v: number) => Math.round(v * c.escala * (0.6 + rnd() * 0.8));
  // À vista no caixa
  for (let i = 0; i < n(1.5); i++) {
    const t = await titulo(c, 'receber', { pessoa: escolher(CLIENTES), data: d, valor: dinheiro(25, 650), parcelas: [{ venc: d, forma: 'Dinheiro' }], rateios: rateioVenda(c), historico: 'Venda balcão' });
    if (t) await receber(c, await parcelaDe('receber', (await parcelasDoTitulo('receber', t.id))[0]), d);
  }
  // À vista no Pix
  for (let i = 0; i < n(0.6); i++) {
    const t = await titulo(c, 'receber', { pessoa: escolher(CLIENTES), data: d, valor: dinheiro(40, 1500), parcelas: [{ venc: d, forma: 'PIX' }], rateios: rateioVenda(c), historico: 'Venda Pix' });
    if (t) await viaPix(c, await parcelaDe('receber', (await parcelasDoTitulo('receber', t.id))[0]), d);
  }
  // Cartão: a parcela do cliente quita e nasce o recebível contra o adquirente
  for (let i = 0; i < n(1.1); i++) {
    const credito = rnd() < 0.65;
    const t = await titulo(c, 'receber', { pessoa: escolher(CLIENTES), data: d, valor: dinheiro(60, 3200), parcelas: [{ venc: d, forma: credito ? 'Cartão de crédito' : 'Cartão de débito' }], rateios: rateioVenda(c), historico: 'Venda cartão' });
    if (!t) continue;
    const [parcela] = await parcelasDoTitulo('receber', t.id);
    const cielo = rnd() < 0.6;
    await tx('cartão', (x) => registrarTransacao(x, c.s, null, {
      parcela_id: parcela, adquirente_id: cielo ? c.cielo : c.stone, adquirente_pessoa_id: cielo ? 4 : 5,
      bandeira: pesado([['Visa', 40], ['Mastercard', 35], ['Elo', 15], ['Amex', 5], ['Hipercard', 5]]), modalidade: credito ? 'credito' : 'debito',
      parcelas: credito ? pesado([[1, 50], [2, 12], [3, 15], [4, 6], [5, 5], [6, 8], [10, 2], [12, 2]]) : 1,
      nsu: `SD${c.e}${String(c.seq++).padStart(6, '0')}`, autorizacao: String(entre(100000, 999999)), origem: pesado([['maquininha', 80], ['link', 10], ['pdv', 10]]), data_venda: d,
    }));
  }
  // A prazo: boleto, Pix, cheque ou transferência, de 1 a 4 parcelas
  for (let i = 0; i < n(1.2); i++) {
    const forma = pesado([['Boleto', 50], ['PIX', 25], ['Transferência', 15], ['Cheque', 10]]);
    const k = pesado([[1, 25], [2, 30], [3, 30], [4, 15]]);
    const prazo = pesado([[28, 40], [30, 60]]);
    await titulo(c, 'receber', {
      pessoa: escolher(CLIENTES), data: d, valor: dinheiro(250, 7500), rateios: rateioVenda(c), historico: `Venda a prazo ${k}x`,
      parcelas: Array.from({ length: k }, (_, j) => ({ venc: proximoUtil(somar(d, prazo * (j + 1) - 1)), forma })),
    });
  }
}

async function compras(c: Cfg, d: string) {
  if (rnd() < 0.85 * c.escala) {
    const [pessoa, contas] = pesado(COMPRAS.map(([p, cs, w]) => [[p, cs] as const, w]));
    const k = pesado([[1, 30], [2, 35], [3, 35]]);
    const centro = contas[0][0].startsWith('3') ? '3' : contas[0][0] === '4.3.02' ? '2' : '1';
    await titulo(c, 'pagar', {
      pessoa, data: d, valor: dinheiro(300, contas[0][0].startsWith('3.1.01') ? 12000 : 2500), historico: contas[0][0].startsWith('3.1') ? 'Compra de mercadorias' : 'Despesa com fornecedor',
      rateios: ratear(c, contas.map(([cod, pct]) => [cod, centro, pct])), parcelas: Array.from({ length: k }, (_, j) => ({ venc: proximoUtil(somar(d, 28 + 7 * j * 2 - 1)), forma: 'Boleto' })),
    });
  }
  // Pequenas despesas pagas no caixa; às vezes digitada duas vezes e estornada
  if (rnd() < 0.3) {
    const [hist, cod] = escolher([['Café e copa', '4.1.03'], ['Correios', '4.1.03'], ['Material de limpeza', '4.1.03'], ['Estacionamento', '4.3.04'], ['Lanche da equipe', '4.2.03']]);
    const dados = { conta_financeira_id: c.caixa, data: d, tipo: 'saida' as const, valor: dinheiro(8, 90), historico: hist, documento: null, plano_conta_id: c.plano.get(cod)!, centro_custo_id: c.centro.get('3')! };
    await tx('despesa caixa', (x) => lancarDireto(x, c.sCaixa, null, dados));
    if (rnd() < 0.05) {
      const dup = await tx('despesa caixa', (x) => lancarDireto(x, c.sCaixa, null, dados));
      if (dup) await tx('estorno movimento', (x) => estornarMovimento(x, c.sCaixa, null, dup, 'Lançado em duplicidade'));
    }
  }
}

async function mensais(c: Cfg, d: string, anterior: string, seguinte: string) {
  const dia = +d.slice(8, 10);
  if (dia >= 10 && +anterior.slice(8, 10) < 10 && anterior.slice(5, 7) === d.slice(5, 7)) {
    const saldo = await saldoEm(pool, c.bb, d);
    if (saldo.gt(40000 * c.escala)) await tx('aplicação', (x) => transferir(x, c.s, null, { conta_origem_id: c.bb, conta_destino_id: c.aplic, data: d, valor: saldo.minus(25000 * c.escala).toDecimalPlaces(0).toFixed(2), historico: 'APLICACAO CDB' }));
  }
  // Antecipação de recebíveis da Cielo com vencimento a mais de 20 dias
  if (dia >= 15 && (+anterior.slice(8, 10) < 15 || anterior.slice(5, 7) !== d.slice(5, 7)) && rnd() < 0.8) {
    const ps = await q(
      `SELECT p.id, p.saldo FROM fin_receber_parcelas p JOIN fin_receber_titulos t ON t.id = p.titulo_id
        WHERE p.empresa_id = ? AND t.origem = 'cartao_adquirente' AND p.conta_financeira_id = ? AND p.status = 'aberta' AND p.vencimento > ? ORDER BY p.vencimento LIMIT ?`,
      [c.e, c.cielo, somar(d, 20), entre(3, 8)],
    );
    if (ps.length) {
      const total = ps.reduce((a, p) => a.plus(p.saldo), new Decimal(0));
      await tx('antecipação', (x) => antecipar(x, c.s, null, { parcelas: ps.map((p) => p.id), data: d, conta_financeira_id: c.bb, valor_liquido: total.times(0.97).toDecimalPlaces(2).toFixed(2), observacoes: 'Antecipação Cielo' }));
    }
  }
  if (seguinte.slice(5, 7) !== d.slice(5, 7)) {
    const saldo = await saldoEm(pool, c.aplic, d);
    if (saldo.gt(0)) {
      const rend = saldo.times(0.0085).toDecimalPlaces(2);
      await tx('rendimento', (x) => lancarDireto(x, c.s, null, { conta_financeira_id: c.aplic, data: d, tipo: 'entrada', valor: rend.toFixed(2), historico: 'REND PAGO APLIC AUT CDB', documento: null, plano_conta_id: c.plano.get('5.1.04')!, centro_custo_id: c.centro.get('1')! }));
    }
    if (+d.slice(5, 7) % 3 === 0) await tx('IOF', (x) => lancarDireto(x, c.s, null, { conta_financeira_id: c.bb, data: d, tipo: 'saida', valor: dinheiro(3, 40), historico: 'IOF SOBRE SALDO DEVEDOR', documento: null, plano_conta_id: c.plano.get('6.1.07')!, centro_custo_id: c.centro.get('1')! }));
    // Resgate quando o banco ficou baixo
    const bb = await saldoEm(pool, c.bb, d);
    if (bb.lt(8000 * c.escala) && saldo.gt(30000)) await tx('resgate', (x) => transferir(x, c.s, null, { conta_origem_id: c.aplic, conta_destino_id: c.bb, data: d, valor: new Decimal(25000 * c.escala).toFixed(2), historico: 'RESGATE CDB' }));
  }
}

async function fechar(c: Cfg, d: string) {
  const id = await sessaoAberta(pool, c.caixa);
  if (!id) return;
  const saldo = await saldoEm(pool, c.caixa, d);
  if (saldo.gt(200)) await tx('sangria', (x) => transferir(x, c.sCaixa, null, { conta_origem_id: c.caixa, conta_destino_id: c.bb, data: d, valor: saldo.minus(200).toFixed(2), historico: `Sangria do caixa (sessão #${id})` }));
  const esperado = await saldoEm(pool, c.caixa, d);
  const quebra = rnd() < 0.08 ? new Decimal(dinheiro(0.5, 12)).times(rnd() < 0.6 ? -1 : 1) : new Decimal(0);
  const contado = Decimal.max(esperado.plus(quebra), 0);
  const moedas = contado.gt(20) ? new Decimal(dinheiro(5, 20)) : new Decimal(0);
  await tx('fechar caixa', (x) => fecharCaixa(x, c.sCaixa, null, id, [{ forma: 'Cédulas', valor: contado.minus(moedas).toFixed(2) }, { forma: 'Moedas', valor: moedas.toFixed(2) }]));
}

// ------------------------------------------------------------------ execução

async function main() {
  const t0 = Date.now();
  const cfgs: Cfg[] = [];
  for (const { id, escala } of EMPRESAS) cfgs.push(await preparar(id, escala));
  const [[ult]]: any = await pool.query("SELECT DATE_FORMAT(MAX(data_emissao), '%Y-%m-%d') d FROM fin_receber_titulos WHERE numero_documento LIKE 'SD%' AND empresa_id IN (?)", [EMPRESAS.map((e) => e.id)]);
  let d = ult?.d ? proximoUtil(ult.d) : INICIO;
  if (ult?.d) console.log(`Retomando em ${d} (último dia gravado ${ult.d}).`);
  const todas = (f: (c: Cfg) => Promise<unknown>) => Promise.all(cfgs.map((c) => f(c).catch((e) => erros.set(`fase ${f.name}`, { n: 1, ex: `${dia}: ${e?.message}` }))));
  while (d <= FIM) {
    dia = d;
    const anterior = proximoUtil(d, -1);
    const seguinte = proximoUtil(d);
    as(d, 8, 0); await todas((c) => abrir(c, d));
    as(d, 8, 20);
    if (anterior.slice(5, 7) !== d.slice(5, 7) || d === INICIO) await todas((c) => inicioDoMes(c, d));
    if (diaSemana(d) === 1) await todas((c) => repasseAdquirentes(c, d));
    as(d, 8, 40); await todas((c) => regua(c));
    as(d, 9, 0); await todas((c) => liquidarReceber(c, d));
    as(d, 10, 0); await todas((c) => liquidarPagar(c, d));
    as(d, 10, 30); await todas((c) => renegociacoes(c, d, 'receber')); await todas((c) => renegociacoes(c, d, 'pagar'));
    as(d, 11, 0); await todas((c) => vendas(c, d));
    as(d, 15, 0); await todas((c) => compras(c, d));
    as(d, 16, 30); await todas((c) => mensais(c, d, anterior, seguinte));
    as(d, 18, 0); await todas((c) => fechar(c, d));
    const falhas = [...erros.values()].reduce((a, x) => a + x.n, 0);
    console.log(`${d}  ${((Date.now() - t0) / 60000).toFixed(1)} min  erros ${falhas}`);
    d = seguinte;
  }
  console.log('\nErros por operação:');
  for (const [k, v] of erros) console.log(`  ${k}: ${v.n}  (ex.: ${v.ex})`);
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  await pool.end();
  process.exit(1);
});
