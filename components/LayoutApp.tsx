import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import Sidebar, { OPCOES_MENU, TELAS_CAIXA } from '@/components/Sidebar';
import { TelaHeader } from '@/components/TelaHeader';
import { RodapeSistema } from '@/components/RodapeSistema';
import { api } from '@/lib/api';

/**
 * Casca das telas logadas, como no Romaneio e no crmWeb: menu, cabeçalho e barra de status ficam aqui, uma vez só,
 * e não são refeitos ao trocar de opção. Cada tela desenha apenas o conteúdo; o título vem da rota.
 */

const TELAS: Record<string, { titulo: string; subtitulo: string; semCabecalho?: boolean }> = {
  '/painel': { titulo: 'Painel financeiro', subtitulo: 'A receber, a pagar e saldo das contas' },
  '/receber': { titulo: 'Contas a receber', subtitulo: 'Parcelas de clientes: baixa com juros e multa proporcionais, prorrogação e estorno' },
  '/pagar': { titulo: 'Contas a pagar', subtitulo: 'Parcelas de fornecedores: agenda, aprovação e pagamento' },
  '/cartao': { titulo: 'Cartão e recebíveis', subtitulo: 'Vendas no cartão, recebíveis contra os adquirentes e antecipação' },
  '/integracao': { titulo: 'Integração bancária', subtitulo: 'Boletos pagos, Pix recebidos e instruções ao BM-Bancos, com retentativa' },
  '/regua': { titulo: 'Régua de cobrança', subtitulo: 'Etapas, modelos de WhatsApp e email com prévia, e o histórico de envios' },
  '/taxas-cartao': { titulo: 'Taxas de cartão', subtitulo: 'Por adquirente, bandeira, modalidade e parcelas; viram despesa no repasse' },
  '/movimentos': { titulo: 'Movimento de contas', subtitulo: 'Entradas e saídas com saldo; lançamento direto, transferência e estorno' },
  '/caixa': { titulo: 'Caixa', subtitulo: 'Abertura com troco, suprimento, sangria e fechamento com contagem' },
  '/conciliacao': { titulo: 'Conciliação bancária', subtitulo: 'Extrato do BM-Bancos × movimentos, com sugestões automáticas' },
  '/regras-conciliacao': { titulo: 'Regras de conciliação', subtitulo: 'Casam linhas do extrato por histórico, documento ou valor' },
  '/fluxo-caixa': { titulo: 'Fluxo de caixa', subtitulo: 'Realizado, previsto e projetado, com alerta de saldo negativo' },
  '/relatorios': { titulo: 'Relatórios', subtitulo: 'DRE, aging, extrato por pessoa, baixas, encargos e previsto × realizado' },
  '/plano-contas': { titulo: 'Plano de contas', subtitulo: 'Contas gerenciais; só as analíticas recebem lançamento' },
  '/centros-custo': { titulo: 'Centros de custo', subtitulo: 'Onde cada valor é classificado, junto com a conta do plano' },
  '/contas': { titulo: 'Contas financeiras', subtitulo: 'Caixas, bancos e carteiras; saldo = saldo inicial + movimentos' },
  '/formas': { titulo: 'Formas de pagamento', subtitulo: 'Mesmos nomes das parcelas de venda e compra; conta padrão e D+n' },
  '/parametros': { titulo: 'Parâmetros', subtitulo: 'Encargos, contas padrão, aprovação de pagamentos e período fechado' },
  '/permissoes': { titulo: 'Permissões', subtitulo: 'O que cada perfil do Master pode fazer no financeiro' },
};

/** Operador de caixa (permissão operador_caixa): só TELAS_CAIXA; o servidor barra o resto com 403 */
const UsuarioCtx = createContext(false);
export const useCaixaRestrito = () => useContext(UsuarioCtx);

/**
 * Caixa físico deste computador (fin_caixa_terminais, pelo token do navegador em lib/api.ts). O admin vincula na tela
 * Caixa; abertura e baixas do operador de caixa usam essa conta (o servidor também trava).
 */
export interface Terminal { id: number; nome: string | null; conta_financeira_id: number; conta_nome: string; sessao: { id: number; aberto_em: string; operador: string | null } | null }
const TerminalCtx = createContext<[number | null, (id: number | null, nome?: string) => Promise<void>, Terminal | null, () => void]>([null, async () => {}, null, () => {}]);
/** [conta do caixa deste computador, vincular, dados com a sessão aberta, recarregar] */
export const useCaixaDoComputador = () => useContext(TerminalCtx);

/** O botão de recarregar do cabeçalho chama o que a tela ativa registrou */
const RefreshCtx = createContext<{ registrar: (fn: (() => void) | null) => void }>({ registrar: () => {} });

/** A tela registra como se recarrega (o botão só aparece nas que registram) */
export function useRefreshDaTela(fn: () => void) {
  const { registrar } = useContext(RefreshCtx);
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    registrar(() => ref.current());
    return () => registrar(null);
  }, [registrar]);
}

export const LayoutApp: React.FC = () => {
  const { pathname } = useLocation();
  const [empresa, setEmpresa] = useState<string | undefined>();
  const [nome, setNome] = useState('');
  // null = ainda não sabe; a tela só abre depois, para o operador de caixa não ver nada de outra rotina
  const [restrito, setRestrito] = useState<boolean | null>(null);
  // Opções liberadas pelo perfil (null = todas)
  const [opcoes, setOpcoes] = useState<string[] | null>(null);
  const [info, setInfo] = useState<Terminal | null>(null);
  const terminal = info?.conta_financeira_id ?? null;
  const recarregarTerminal = useCallback(() => void api('/api/financ/caixa/terminal').then((r) => setInfo(r.terminal)).catch(() => {}), []);
  const setTerminal = useCallback(async (id: number | null, nomeTerminal?: string) => {
    await api('/api/financ/caixa/terminal', 'PUT', { conta_financeira_id: id, nome: nomeTerminal || null });
    recarregarTerminal();
  }, [recarregarTerminal]);
  // Situação do caixa no rodapé: relida a cada troca de tela (as telas que abrem/fecham chamam recarregar)
  useEffect(() => {
    if (restrito !== null) recarregarTerminal();
  }, [pathname, restrito, recarregarTerminal]);
  const [refresh, setRefresh] = useState<(() => void) | null>(null);
  const registrar = useCallback((fn: (() => void) | null) => setRefresh(() => fn), []);

  useEffect(() => {
    fetch('/api/user')
      .then((r) => (r.ok ? r.json() : null))
      .then((u) => {
        setRestrito(!!u?.caixaRestrito);
        if (!u) return;
        setNome(u.userName || '');
        setEmpresa(u.empresaNome);
        setOpcoes(u.opcoes ?? null);
      })
      .catch(() => setRestrito(false));
  }, []);

  // Opção do catálogo que o perfil não libera: vai para a primeira liberada (ou avisa que não há nenhuma)
  const opcao = OPCOES_MENU.find((h) => pathname.startsWith(h));
  const bloqueada = !!opcoes && !!opcao && !opcoes.includes(opcao);
  const primeira = opcoes ? OPCOES_MENU.find((h) => opcoes.includes(h)) : undefined;

  const tela = TELAS[pathname] ?? { titulo: '', subtitulo: '' };
  return (
    <UsuarioCtx.Provider value={!!restrito}>
    <TerminalCtx.Provider value={[terminal, setTerminal, info, recarregarTerminal]}>
    <RefreshCtx.Provider value={{ registrar }}>
      <div className="min-h-screen bg-elegant-bg font-sans text-elegant-text">
        <Sidebar userName={nome || 'Admin'} restrito={!!restrito} opcoes={opcoes} />
        <div className="lg:ml-[var(--larg-menu)] h-screen flex flex-col min-w-0 overflow-hidden">
          {!tela.semCabecalho && <TelaHeader titulo={tela.titulo} subtitulo={tela.subtitulo} empresaNome={empresa} onRefresh={refresh ?? undefined} />}
          <div className="flex-1 min-h-0 flex flex-col">
            {restrito === null ? null : restrito && !TELAS_CAIXA.includes(pathname) ? <Navigate to="/caixa" replace /> : bloqueada ? (
              primeira ? <Navigate to={primeira} replace /> : <div className="p-8 text-sm text-stone-500">Nenhuma opção deste módulo liberada para o seu perfil.</div>
            ) : <Outlet />}
          </div>
          <RodapeSistema terminal={info} />
        </div>
      </div>
    </RefreshCtx.Provider>
    </TerminalCtx.Provider>
    </UsuarioCtx.Provider>
  );
};
