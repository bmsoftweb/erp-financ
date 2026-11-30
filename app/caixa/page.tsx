import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, FileText, Lock, Monitor } from 'lucide-react';
import { useCaixaDoComputador, useCaixaRestrito, useRefreshDaTela } from '@/components/LayoutApp';
import { ListaCrm } from '@/components/ListaCrm';
import { BotaoAcao, Vazio } from '@/components/MenuAcoes';
import { AvisoErro } from '@/components/AvisoErro';
import { NumberField } from '@/components/NumberField';
import { Janela } from '@/components/Janela';
import { Campo, GradeCampos, INPUT_CLASS, ResumoRegistro, TelaCheia } from '@/components/FormCrm';
import { AbasCrm } from '@/components/TelaHeader';
import { api, dataBr, moeda } from '@/lib/api';
import { carregarApoio, Etiqueta, ORIGEM_MOV, somar, type Apoio } from '@/lib/financ';

/** Diferença em centavos (só exibição; o servidor recalcula em Decimal) */
const dif = (contado: unknown, esperado: unknown) => Math.round((Number(contado || 0) - Number(esperado || 0)) * 100) / 100;
const corDif = (v: number) => (v ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400');
/** Detalhe da sessão (saldo por espécie e vendas no cartão), para sangria e fechamento */
function useSessao(id: number) {
  const [x, setX] = useState<any>(null);
  const [erro, setErro] = useState('');
  useEffect(() => void api(`/api/financ/caixa/sessoes/${id}`).then(setX).catch((e) => setErro(e.message)), [id]);
  return [x, erro, setErro] as const;
}

const dataHora = (v: string | null) => (v ? new Date(v).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
const STATUS: Record<string, { rotulo: string; cor: string }> = {
  aberto: { rotulo: 'Aberto', cor: 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950/50' },
  fechado: { rotulo: 'Fechado', cor: 'text-stone-500 bg-stone-100 dark:text-stone-400 dark:bg-stone-800' },
};

/** Caixa: abertura com troco, suprimento, sangria e fechamento por espécie (só a diferença do dinheiro vira quebra de caixa) */
export default function CaixaPage() {
  const [linhas, setLinhas] = useState<any[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [apoio, setApoio] = useState<Apoio | null>(null);
  const [abrir, setAbrir] = useState(false);
  const [mover, setMover] = useState<{ sessao: any; acao: 'suprimento' | 'sangria' } | null>(null);
  const [fechar, setFechar] = useState<any>(null);
  // Movimentos da sessão: aba MDI invisível em tela cheia; a lista fica montada por baixo (filtro, página e rolagem)
  const [detalhe, setDetalhe] = useState<any>(null);
  const [erro, setErro] = useState('');
  const [ok, setOk] = useState('');
  const [vincular, setVincular] = useState(false);
  const restrito = useCaixaRestrito();
  const [terminal, setTerminal, , recarregarTerminal] = useCaixaDoComputador();
  const nomeTerminal = apoio?.contas.find((c) => c.id === terminal)?.nome ?? (terminal ? `conta #${terminal}` : '');

  const carregar = useCallback(async () => {
    try {
      // Operador de caixa vê só as sessões do caixa deste computador
      setLinhas(await api(`/api/financ/caixa/sessoes${restrito && terminal ? `?conta=${terminal}` : ''}`));
    } catch (e: any) {
      setErro(e.message);
    } finally {
      setCarregando(false);
    }
  }, [restrito, terminal]);
  useEffect(() => void carregar(), [carregar]);
  useEffect(() => void carregarApoio().then(setApoio).catch((e) => setErro(e.message)), []);
  useRefreshDaTela(carregar);
  const feito = (m: string) => (setOk(m), void carregar(), void carregarApoio().then(setApoio), recarregarTerminal());
  const aberto = (r: any) => r.status === 'aberto';

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <AbasCrm
        lista="Caixa"
        total={linhas.length}
        abas={detalhe ? [{ key: 'sessao', titulo: `Sessão #${detalhe.id}` }] : []}
        ativa={detalhe ? 'sessao' : null}
        onAtivar={(k) => k === null && setDetalhe(null)}
        onFechar={() => setDetalhe(null)}
      />
      {detalhe && <DetalheSessao sessao={detalhe} onVoltar={() => setDetalhe(null)} />}
      <div className={detalhe ? 'hidden' : 'flex-1 flex flex-col min-h-0 min-w-0'}>
      <ListaCrm
        className="flex-1"
        id="caixa_sessoes"
        linhas={linhas}
        carregando={carregando}
        chave={(r) => r.id}
        onNovo={restrito && !terminal ? undefined : () => setAbrir(true)}
        rotuloNovo="Abrir caixa"
        barraExtra={restrito ? (
          terminal ? (
            <span className="h-[34px] flex items-center gap-1.5 px-3 rounded-lg text-xs font-semibold text-stone-600 dark:text-stone-300 border border-stone-200 dark:border-stone-700"><Monitor className="w-4 h-4" /> {nomeTerminal}</span>
          ) : (
            <span className="h-[34px] flex items-center gap-1.5 px-3 rounded-lg text-xs font-semibold text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40"><Monitor className="w-4 h-4" /> Computador sem caixa vinculado: peça ao administrador</span>
          )
        ) : (
          <button type="button" onClick={() => setVincular(true)} title="Caixa deste computador" data-dica-desc="Vincula este computador a um caixa físico: abertura e recebimentos do operador vão para ele" className="h-[34px] flex items-center gap-1.5 px-3 rounded-lg text-xs font-semibold border border-stone-300 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 cursor-pointer">
            <Monitor className="w-4 h-4" /> {terminal ? `Este computador: ${nomeTerminal}` : 'Vincular este computador'}
          </button>
        )}
        vazio="Nenhuma sessão de caixa. Abra o caixa numa conta do tipo caixa."
        colunas={[
          { key: 'id', label: 'Sessão', alinhar: 'numero', largura: 70 },
          { key: 'conta_nome', label: 'Caixa', largura: 160 },
          { key: 'status', label: 'Situação', largura: 90, render: (r) => <Etiqueta texto={STATUS[r.status]?.rotulo ?? r.status} cor={STATUS[r.status]?.cor ?? ''} /> },
          { key: 'operador_nome', label: 'Operador', largura: 110 },
          { key: 'aberto_em', label: 'Aberto em', alinhar: 'centro', largura: 130, render: (r) => dataHora(r.aberto_em) },
          { key: 'valor_abertura', label: 'Troco', alinhar: 'numero', largura: 100, render: (r) => moeda(r.valor_abertura) },
          { key: 'saldo_atual', label: 'Saldo atual', alinhar: 'numero', largura: 110, render: (r) => (aberto(r) ? moeda(r.saldo_atual) : '') },
          { key: 'fechado_em', label: 'Fechado em', alinhar: 'centro', largura: 130, render: (r) => dataHora(r.fechado_em) },
          { key: 'valor_esperado', label: 'Esperado', alinhar: 'numero', largura: 100, render: (r) => (r.valor_esperado != null ? moeda(r.valor_esperado) : '') },
          { key: 'valor_contado', label: 'Contado', alinhar: 'numero', largura: 100, render: (r) => (r.valor_contado != null ? moeda(r.valor_contado) : '') },
          { key: 'diferenca', label: 'Quebra', alinhar: 'numero', largura: 90, render: (r) => (r.diferenca != null ? <span className={Number(r.diferenca) ? 'text-rose-600 font-semibold' : ''}>{moeda(r.diferenca)}</span> : '') },
          { key: 'fechado_por_nome', label: 'Fechado por', largura: 110 },
        ]}
        acoes={(r) => (
          <>
            {aberto(r) ? <BotaoAcao icone={ArrowDownToLine} titulo="Suprimento" descricao="Dinheiro de outra conta (cofre, banco) para o caixa" tom="verde" onClick={() => setMover({ sessao: r, acao: 'suprimento' })} /> : <Vazio icone={ArrowDownToLine} titulo="Suprimento" />}
            {aberto(r) ? <BotaoAcao icone={ArrowUpFromLine} titulo="Sangria" descricao="Retirada do caixa para outra conta (cofre, banco)" onClick={() => setMover({ sessao: r, acao: 'sangria' })} /> : <Vazio icone={ArrowUpFromLine} titulo="Sangria" />}
            {aberto(r) ? <BotaoAcao icone={Lock} titulo="Fechar caixa" rotulo="Fechar" descricao="Contagem por espécie; só a diferença do dinheiro vira lançamento em Quebra de caixa" tom="perigo" onClick={() => setFechar(r)} /> : <Vazio icone={Lock} titulo="Fechar caixa" rotulo="Fechar" />}
            <BotaoAcao icone={FileText} titulo="Movimentos da sessão" rotulo="Detalhe" descricao="Recebimentos, suprimentos, sangrias e quebra" onClick={() => setDetalhe(r)} />
          </>
        )}
      />
      </div>

      {vincular && apoio && <VincularDialog apoio={apoio} atual={terminal} gravar={setTerminal} onFechar={() => setVincular(false)} onFeito={(id) => (setVincular(false), setOk(id ? 'Computador vinculado ao caixa.' : 'Computador desvinculado.'))} />}
      {abrir && apoio && <AbrirDialog apoio={apoio} terminal={terminal} fixo={restrito} onFechar={() => setAbrir(false)} onFeito={(m) => (setAbrir(false), feito(m))} />}
      {mover && apoio && <MoverDialog apoio={apoio} {...mover} onFechar={() => setMover(null)} onFeito={(m) => (setMover(null), feito(m))} />}
      {fechar && <FecharDialog sessao={fechar} onFechar={() => setFechar(null)} onFeito={(m) => (setFechar(null), feito(m))} />}
      {erro && <AvisoErro mensagem={erro} onFechar={() => setErro('')} />}
      {ok && <AvisoErro tom="sucesso" mensagem={ok} onFechar={() => setOk('')} />}
    </div>
  );
}

/** Caixa físico deste computador (fin_caixa_terminais, pela identificação gravada neste navegador) */
function VincularDialog({ apoio, atual, gravar, onFechar, onFeito }: { apoio: Apoio; atual: number | null; gravar: (id: number | null, nome?: string) => Promise<void>; onFechar: () => void; onFeito: (id: number | null) => void }) {
  const caixas = apoio.contas.filter((c) => c.tipo === 'caixa');
  const [conta, setConta] = useState<number | ''>(atual ?? '');
  const [nome, setNome] = useState('');
  return (
    <Janela
      titulo="Caixa deste computador"
      subtitulo="Num computador de balcão, o operador de caixa abre, recebe e faz sangria sempre neste caixa. Só administradores vinculam."
      largura="max-w-lg"
      onFechar={onFechar}
      confirmar="Gravar"
      onConfirmar={async () => {
        await gravar(conta || null, nome);
        onFeito(conta || null);
      }}
    >
      <GradeCampos>
        <Campo rotulo="Caixa" span={2} dica={!caixas.length ? 'Cadastre uma conta financeira do tipo caixa.' : 'Em branco: computador comum, sem caixa.'}>
          <select autoFocus value={conta} onChange={(e) => setConta(e.target.value ? Number(e.target.value) : '')} className={INPUT_CLASS}>
            <option value="">Nenhum (computador comum)</option>
            {caixas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
        </Campo>
        <Campo rotulo="Nome do computador" span={2} dica="Opcional: ex. Balcão 1">
          <input maxLength={60} value={nome} disabled={!conta} onChange={(e) => setNome(e.target.value)} onFocus={(e) => e.target.select()} className={INPUT_CLASS} />
        </Campo>
      </GradeCampos>
    </Janela>
  );
}

function AbrirDialog({ apoio, terminal, fixo, onFechar, onFeito }: { apoio: Apoio; terminal: number | null; fixo: boolean; onFechar: () => void; onFeito: (m: string) => void }) {
  const caixas = apoio.contas.filter((c) => c.tipo === 'caixa');
  const [conta, setConta] = useState<number | ''>(terminal ?? (caixas.length === 1 ? caixas[0].id : ''));
  const saldo = caixas.find((c) => c.id === conta)?.saldo ?? '';
  const [troco, setTroco] = useState(saldo);
  return (
    <Janela
      titulo="Abrir caixa"
      subtitulo="Informe o troco contado na abertura. O saldo do caixa só muda com movimentos (suprimento, recebimentos, sangria)."
      largura="max-w-lg"
      onFechar={onFechar}
      confirmar="Abrir"
      tom="verde"
      desabilitado={!conta}
      onConfirmar={async () => {
        const r = await api('/api/financ/caixa/sessoes', 'POST', { conta_financeira_id: conta, valor_abertura: troco || '0' });
        onFeito(`Caixa aberto (sessão #${r.id}).`);
      }}
    >
      <GradeCampos>
        <Campo rotulo="Caixa" span={2} dica={!caixas.length ? 'Cadastre uma conta financeira do tipo caixa.' : terminal ? 'Caixa deste computador' : undefined}>
          <select autoFocus={!conta} required disabled={fixo} value={conta} onChange={(e) => { const id = e.target.value ? Number(e.target.value) : ''; setConta(id); setTroco(caixas.find((c) => c.id === id)?.saldo ?? ''); }} className={INPUT_CLASS}>
            <option value="">Escolha o caixa…</option>
            {caixas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
        </Campo>
        <Campo rotulo="Troco" span={2} dica={conta ? `Saldo do caixa: R$ ${moeda(saldo)}` : undefined}><NumberField autoFocus={!!conta} scale={2} value={troco} onChange={setTroco} className={INPUT_CLASS} /></Campo>
      </GradeCampos>
    </Janela>
  );
}

function MoverDialog({ apoio, sessao, acao, onFechar, onFeito }: { apoio: Apoio; sessao: any; acao: 'suprimento' | 'sangria'; onFechar: () => void; onFeito: (m: string) => void }) {
  const outras = apoio.contas.filter((c) => c.id !== sessao.conta_financeira_id);
  const [conta, setConta] = useState<number | ''>(outras.length === 1 ? outras[0].id : '');
  const [valor, setValor] = useState('');
  const [hist, setHist] = useState('');
  const sup = acao === 'suprimento';
  // Sangria escolhe a espécie que sai (dinheiro, cheque, vale...); suprimento é sempre dinheiro
  const [x, erro, setErro] = useSessao(sessao.id);
  const especies: any[] = x?.especies ?? [];
  const [especie, setEspecie] = useState('');
  const saldoEsp = especies.find((e) => String(e.forma_pagamento_id ?? '') === especie)?.saldo ?? '0';
  return (
    <Janela
      titulo={`${sup ? 'Suprimento' : 'Sangria'} · ${sessao.conta_nome}`}
      subtitulo={sup ? 'Dinheiro de outra conta para o caixa, hoje.' : `Transferência do caixa para outra conta, hoje. Saldo do caixa: R$ ${moeda(sessao.saldo_atual)}.`}
      largura="max-w-lg"
      onFechar={onFechar}
      confirmar={sup ? 'Suprir' : 'Retirar'}
      desabilitado={!conta || !Number(valor)}
      onConfirmar={async () => {
        await api(`/api/financ/caixa/sessoes/${sessao.id}/${acao}`, 'POST', { conta_id: conta, valor, historico: hist || null, forma_pagamento_id: sup || !especie ? null : Number(especie) });
        onFeito(sup ? 'Suprimento lançado.' : 'Sangria lançada.');
      }}
    >
      <GradeCampos>
        <Campo rotulo={sup ? 'De (conta)' : 'Para (conta)'} span={2}>
          <select autoFocus={!conta} required value={conta} onChange={(e) => setConta(e.target.value ? Number(e.target.value) : '')} className={INPUT_CLASS}>
            <option value="">Escolha…</option>
            {outras.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
        </Campo>
        {!sup && (
          <Campo rotulo="Espécie" span={2}>
            <select required value={especie} onChange={(e) => setEspecie(e.target.value)} className={INPUT_CLASS} title={`Saldo no caixa: R$ ${moeda(saldoEsp)}`}>
              {(especies.length ? especies : [{ forma_pagamento_id: null, especie: 'Dinheiro', saldo: sessao.saldo_atual }]).map((e) => (
                <option key={e.forma_pagamento_id ?? 0} value={e.forma_pagamento_id ?? ''}>{e.especie} (R$ {moeda(e.saldo)})</option>
              ))}
            </select>
          </Campo>
        )}
        <Campo rotulo="Valor" span={2}><NumberField autoFocus={!!conta} required scale={2} value={valor} onChange={setValor} className={INPUT_CLASS} /></Campo>
        <Campo rotulo="Histórico" span={4}><input maxLength={255} value={hist} onChange={(e) => setHist(e.target.value)} onFocus={(e) => e.target.select()} className={INPUT_CLASS} /></Campo>
      </GradeCampos>
      {erro && <AvisoErro mensagem={erro} onFechar={() => setErro('')} />}
    </Janela>
  );
}

/**
 * Fechamento por espécie: Esperado (saldo da espécie no caixa) × Contado. Só a diferença do dinheiro vira lançamento em
 * Quebra de caixa; cheques, vales etc. e os comprovantes de cartão (× vendas no cartão da sessão) só mostram a diferença.
 */
function FecharDialog({ sessao, onFechar, onFeito }: { sessao: any; onFechar: () => void; onFeito: (m: string) => void }) {
  const [x, erro, setErro] = useSessao(sessao.id);
  const especies: any[] = x?.especies ?? [];
  const [contado, setContado] = useState<Record<string, string>>({});
  const [cartaoQtd, setCartaoQtd] = useState('');
  const [cartaoValor, setCartaoValor] = useState('');
  const chave = (e: any) => String(e.forma_pagamento_id ?? 0);
  const temCartao = Number(x?.cartao?.quantidade) > 0;
  const totEsperado = somar(especies.map((e) => e.saldo));
  const totContado = somar(especies.map((e) => contado[chave(e)]));
  const th = 'px-2 py-1.5 font-medium text-stone-500';
  return (
    <Janela
      titulo={`Fechar caixa · ${sessao.conta_nome} (sessão #${sessao.id})`}
      subtitulo={`Conte cada espécie. Só a diferença do dinheiro vira lançamento em Quebra de caixa, com o operador ${sessao.operador_nome ?? ''}.`}
      largura="max-w-2xl"
      onFechar={onFechar}
      confirmar="Fechar caixa"
      tom="perigo"
      desabilitado={!x}
      onConfirmar={async () => {
        const r = await api(`/api/financ/caixa/sessoes/${sessao.id}/fechar`, 'POST', {
          contagem: especies.map((e) => ({ forma_pagamento_id: e.forma_pagamento_id, forma: e.especie, valor: contado[chave(e)] || '0' })),
          cartao: temCartao || cartaoQtd || cartaoValor ? { quantidade: Number(cartaoQtd || 0), valor: cartaoValor || '0' } : null,
        });
        onFeito(Number(r.quebra) ? `Caixa fechado com quebra de R$ ${moeda(r.quebra)} no dinheiro.` : 'Caixa fechado sem quebra no dinheiro.');
      }}
    >
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-stone-200 dark:border-stone-800">
            <th className={`${th} text-left`}>Espécie</th>
            <th className={`${th} text-right`}>Esperado</th>
            <th className={`${th} text-right w-40`}>Contado</th>
            <th className={`${th} text-right`}>Diferença</th>
          </tr>
        </thead>
        <tbody>
          {especies.map((e, i) => {
            const d = dif(contado[chave(e)], e.saldo);
            return (
              <tr key={chave(e)} className="border-b border-stone-100 dark:border-stone-800/60">
                <td className="px-2 py-1">{e.especie}{e.forma_pagamento_id == null && <span className="ml-1 text-xs text-stone-400">(quebra)</span>}</td>
                <td className="px-2 py-1 text-right tabular-nums">{moeda(e.saldo)}</td>
                <td className="px-2 py-1">
                  <NumberField autoFocus={i === 0} scale={2} value={contado[chave(e)] ?? ''} onChange={(v) => setContado({ ...contado, [chave(e)]: v })} className={`${INPUT_CLASS} text-right`} />
                </td>
                <td className={`px-2 py-1 text-right tabular-nums font-medium ${corDif(d)}`}>{moeda(d)}</td>
              </tr>
            );
          })}
          <tr className="font-semibold">
            <td className="px-2 py-1.5">Total</td>
            <td className="px-2 py-1.5 text-right tabular-nums">{moeda(totEsperado)}</td>
            <td className="px-2 py-1.5 text-right tabular-nums">{moeda(totContado)}</td>
            <td className={`px-2 py-1.5 text-right tabular-nums ${corDif(dif(totContado, totEsperado))}`}>{moeda(dif(totContado, totEsperado))}</td>
          </tr>
        </tbody>
      </table>
      {/* Comprovantes de cartão: conferência com as vendas no cartão da sessão, sem lançamento */}
      <div className="mt-4 rounded-md border border-stone-200 dark:border-stone-800 p-3">
        <p className="text-sm font-medium">Comprovantes de cartão <span className="font-normal text-xs text-stone-500">(só conferência, não lança quebra)</span></p>
        <div className="mt-2 grid grid-cols-[1fr_7rem_10rem] gap-x-3 gap-y-1 items-center text-sm">
          <span className="text-stone-500">Vendas no cartão na sessão</span>
          <span className="text-right tabular-nums">{x?.cartao?.quantidade ?? 0} un.</span>
          <span className="text-right tabular-nums">R$ {moeda(x?.cartao?.valor ?? 0)}</span>
          <span className="text-stone-500">Comprovantes contados</span>
          <NumberField scale={0} value={cartaoQtd} onChange={setCartaoQtd} className={`${INPUT_CLASS} text-right`} />
          <NumberField scale={2} value={cartaoValor} onChange={setCartaoValor} className={`${INPUT_CLASS} text-right`} />
          <span className="text-stone-500">Diferença</span>
          <span className={`text-right tabular-nums font-medium ${corDif(Number(cartaoQtd || 0) - Number(x?.cartao?.quantidade ?? 0))}`}>{Number(cartaoQtd || 0) - Number(x?.cartao?.quantidade ?? 0)} un.</span>
          <span className={`text-right tabular-nums font-medium ${corDif(dif(cartaoValor, x?.cartao?.valor))}`}>R$ {moeda(dif(cartaoValor, x?.cartao?.valor))}</span>
        </div>
      </div>
      {erro && <AvisoErro mensagem={erro} onFechar={() => setErro('')} />}
    </Janela>
  );
}

/** Movimentos da sessão em tela cheia (aba MDI invisível): recebimentos, suprimentos, sangrias e quebra */
function DetalheSessao({ sessao, onVoltar }: { sessao: any; onVoltar: () => void }) {
  const id = sessao.id;
  const [x, setX] = useState<any>(null);
  const [erro, setErro] = useState('');
  useEffect(() => void api(`/api/financ/caixa/sessoes/${id}`).then(setX).catch((e) => setErro(e.message)), [id]);
  const mov = x?.movimentos ?? [];
  const dia = (v: string | null) => {
    if (!v) return null;
    const d = new Date(v);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  // Extrato da sessão: SALDO INICIAL (na abertura), movimentos com saldo corrido e SALDO FINAL
  const linhas = x
    ? [
        { id: 'inicial', especial: true, data: dia(sessao.aberto_em), historico: 'SALDO INICIAL', saldo: x.saldo_abertura },
        ...mov,
        { id: 'final', especial: true, data: dia(sessao.fechado_em), historico: 'SALDO FINAL', saldo: x.saldo_final },
        // Uma linha por espécie (dinheiro, cheque...): o SALDO FINAL aberto em cada uma
        ...(x.saldo_final_especies ?? []).map((e: any) => ({
          id: `final-${e.forma_pagamento_id ?? 0}`, especial: true, data: dia(sessao.fechado_em), historico: `SALDO ${String(e.especie).toUpperCase()}`, especie: e.especie, saldo: e.saldo,
        })),
      ]
    : [];
  const forte = (r: any, v: React.ReactNode) => (r.especial ? <b>{v}</b> : v);
  return (
    <TelaCheia larga rodape={`Sessão de caixa #${id} • ${sessao.conta_nome} • Movimentos`} onVoltar={onVoltar}>
      <ResumoRegistro
        titulo="Sessão de caixa"
        nome={`${sessao.conta_nome} · ${STATUS[sessao.status]?.rotulo ?? sessao.status}`}
        id={id}
        descricao={[
          `Operador ${sessao.operador_nome ?? ''}`,
          `aberto em ${dataHora(sessao.aberto_em)}`,
          sessao.fechado_em ? `fechado em ${dataHora(sessao.fechado_em)}` : null,
          x ? `troco R$ ${moeda(x.valor_abertura)}` : null,
          x ? `entradas R$ ${moeda(somar(mov.filter((m: any) => m.tipo === 'entrada').map((m: any) => m.valor)))}` : null,
          x ? `saídas R$ ${moeda(somar(mov.filter((m: any) => m.tipo === 'saida').map((m: any) => m.valor)))}` : null,
          x ? `saldo atual R$ ${moeda(x.saldo_atual)}` : null,
          x?.especies ? `por espécie: ${x.especies.map((e: any) => `${e.especie} R$ ${moeda(e.saldo)}`).join(', ')}` : null,
          x && Number(x.cartao?.quantidade) ? `cartão: ${x.cartao.quantidade} venda(s) R$ ${moeda(x.cartao.valor)}` : null,
          x?.contagem
            ? `contagem: ${(typeof x.contagem === 'string' ? JSON.parse(x.contagem) : x.contagem)
                .map((c: any) => `${c.forma}${c.cartao ? ` ${c.quantidade} un.` : ''} R$ ${moeda(c.valor)}${Number(c.diferenca) ? ` (dif. R$ ${moeda(c.diferenca)})` : ''}`)
                .join(', ')}`
            : null,
        ].filter(Boolean).join(' · ')}
      />
      <ListaCrm<any>
        id="caixa_movimentos"
        // Grade de borda a borda, como o resumo (anula o padding e o espaço da TelaCheia)
        className="flex-1 min-h-[50vh] -mx-5 -mb-5 !mt-0"
        linhas={linhas}
        carregando={!x && !erro}
        chave={(r) => r.id}
        paginar={false}
        ordenavel={false}
        vazio="Nenhum movimento nesta sessão."
        colunas={[
          { key: 'data', label: 'Data', alinhar: 'centro', largura: 92, render: (r) => forte(r, dataBr(r.data)) },
          { key: 'historico', label: 'Histórico', largura: 300, render: (r) => forte(r, r.historico) },
          { key: 'origem', label: 'Origem', largura: 120, render: (r) => (r.especial ? '' : ORIGEM_MOV[r.origem] ?? r.origem) },
          { key: 'especie', label: 'Espécie', largura: 130 },
          { key: 'entrada', label: 'Entrada', alinhar: 'numero', largura: 110, render: (r) => (r.tipo === 'entrada' ? moeda(r.valor) : '') },
          { key: 'saida', label: 'Saída', alinhar: 'numero', largura: 110, render: (r) => (r.tipo === 'saida' ? moeda(r.valor) : '') },
          { key: 'saldo', label: 'Saldo', alinhar: 'numero', largura: 110, render: (r) => forte(r, moeda(r.saldo)) },
          { key: 'usuario_login', label: 'Usuário', largura: 100 },
        ]}
      />
      {erro && <AvisoErro mensagem={erro} onFechar={() => setErro('')} />}
    </TelaCheia>
  );
}
