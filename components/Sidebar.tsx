
import React, { useLayoutEffect, useState } from 'react';
import { usePathname, useRouter } from '@/lib/nav';
import Link from '@/lib/link';
import {
  LayoutDashboard, ArrowDownCircle, ArrowUpCircle, ListTree, Network, Landmark, CreditCard, Settings, BarChart3, ShieldCheck, ArrowLeftRight, Wallet, GitCompareArrows, ListFilter, TrendingUp, FileBarChart, Percent, Plug, WalletCards,
  LogOut, Menu, X, User, Sun, Moon, ChevronLeft, ChevronRight, type LucideIcon,
  MessageSquareText, Building2, ExternalLink,
} from 'lucide-react';
import { useTheme } from '@/context/ThemeContext';
import { fecharNoMaster } from '@/lib/origemMaster';
import { AvisoErro } from '@/components/AvisoErro';
import { api, comTema } from '@/lib/api';

const CHAVE_RECOLHIDO = 'financ_menu_recolhido';

/**
 * href = tela do próprio app; externo = rota da API que devolve { url } de outro app, aberto numa aba nova.
 * sigla: dentro do Master, abre como aba do módulo de mesma sigla lá (a rota devolve também { masters })
 */
type Item = { name: string; icon: LucideIcon; sigla?: string } & ({ href: string; externo?: never } | { externo: string; href?: never });

/** Telas do operador de caixa (permissão operador_caixa) */
export const TELAS_CAIXA = ['/caixa', '/receber'];

// Mesmo desenho do crmWeb: grupos com título e opções soltas
const GRUPOS: { titulo: string; itens: Item[] }[] = [
  {
    titulo: 'Financeiro',
    itens: [
      { name: 'Painel', icon: LayoutDashboard, href: '/painel' },
      { name: 'Contas a receber', icon: ArrowDownCircle, href: '/receber' },
      { name: 'Contas a pagar', icon: ArrowUpCircle, href: '/pagar' },
      { name: 'Cartão e recebíveis', icon: WalletCards, href: '/cartao' },
      { name: 'Integração bancária', icon: Plug, href: '/integracao' },
      { name: 'Rotinas Bancárias', icon: Building2, externo: '/api/financ/bancos-link', sigla: 'BAN' },
      { name: 'Régua de cobrança', icon: MessageSquareText, href: '/regua' },
    ],
  },
  {
    titulo: 'Caixa e bancos',
    itens: [
      { name: 'Movimento de contas', icon: ArrowLeftRight, href: '/movimentos' },
      { name: 'Caixa', icon: Wallet, href: '/caixa' },
      { name: 'Conciliação bancária', icon: GitCompareArrows, href: '/conciliacao' },
      { name: 'Regras de conciliação', icon: ListFilter, href: '/regras-conciliacao' },
      { name: 'Fluxo de caixa', icon: TrendingUp, href: '/fluxo-caixa' },
      { name: 'Relatórios', icon: FileBarChart, href: '/relatorios' },
    ],
  },
  {
    titulo: 'Cadastros',
    itens: [
      { name: 'Plano de contas', icon: ListTree, href: '/plano-contas' },
      { name: 'Centros de custo', icon: Network, href: '/centros-custo' },
      { name: 'Contas financeiras', icon: Landmark, href: '/contas' },
      { name: 'Formas de pagamento', icon: CreditCard, href: '/formas' },
      { name: 'Taxas de cartão', icon: Percent, href: '/taxas-cartao' },
      { name: 'Parâmetros', icon: Settings, href: '/parametros' },
      { name: 'Permissões', icon: ShieldCheck, href: '/permissoes' },
    ],
  },
];

/** Opções do menu (href) do catálogo do Master (TELAS_MODULOS.FIN); a ordem é a do menu */
export const OPCOES_MENU = GRUPOS.flatMap((g) => g.itens.flatMap((i) => (i.href ? [i.href] : [])));

interface SidebarProps {
  userName: string;
  /** Opções liberadas pelo perfil (sys_perfis.acessos); null = todas */
  opcoes?: string[] | null;
  /** Operador de caixa: menu só com Caixa e Contas a receber */
  restrito?: boolean;
}

export default function Sidebar({ userName, restrito, opcoes }: SidebarProps) {
  const [mobileAberto, setMobileAberto] = useState(false);
  // Desktop: recolhido (só os ícones), lembrado neste navegador
  const [recolhido, setRecolhido] = useState(() => {
    try {
      return localStorage.getItem(CHAVE_RECOLHIDO) === '1';
    } catch {
      return false;
    }
  });
  const [erro, setErro] = useState('');
  const router = useRouter();
  const pathname = usePathname();
  const { theme, toggleTheme } = useTheme();

  /** Abre outro app já logado (aba aberta no clique, para o navegador não bloquear) */
  const abrirExterno = async (rotaApi: string, sigla?: string, titulo?: string) => {
    setMobileAberto(false);
    // Dentro do Master (iframe): ele abre o módulo numa aba dele; o link só vai para o endereço do Master (MASTER_URL)
    if (sigla && window.parent !== window) {
      try {
        const { url, masters } = await api<{ url: string; masters?: string[] }>(rotaApi);
        if (masters?.length) {
          for (const m of masters) window.parent.postMessage({ tipo: 'bm:abrir-modulo', sigla, titulo, url }, m);
          return;
        }
      } catch (e: any) {
        return setErro(e.message);
      }
    }
    const aba = window.open('', '_blank');
    if (aba) aba.opener = null;
    try {
      const url = comTema((await api<{ url: string }>(rotaApi)).url);
      if (aba) aba.location.href = url;
      else if (!window.open(url, '_blank', 'noopener')) setErro('O navegador bloqueou a nova aba: libere as janelas pop-up deste endereço.');
    } catch (e: any) {
      aba?.close();
      setErro(e.message);
    }
  };

  // As páginas usam --larg-menu como margem esquerda
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--larg-menu', recolhido ? '4rem' : '16rem');
  }, [recolhido]);

  const alternar = () =>
    setRecolhido((r) => {
      try {
        localStorage.setItem(CHAVE_RECOLHIDO, r ? '0' : '1');
      } catch {
        // sem storage: vale só até recarregar
      }
      return !r;
    });

  const handleLogout = async () => {
    await fetch('/api/logout', { method: 'POST' });
    // Aberto pelo Master: fecha a aba em vez de ir para o login
    if (fecharNoMaster()) return;
    router.push('/');
  };

  const conteudo = (rec: boolean) => (
    <div className="flex flex-col h-full bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 border-r border-stone-200 dark:border-stone-800 select-none">
      {/* Marca: mesma altura do header das telas */}
      <div className={`h-[var(--altura-topo)] shrink-0 ${rec ? 'justify-center' : 'px-4 justify-between'} border-b border-stone-200 dark:border-stone-800/80 flex items-center gap-3 bg-stone-50/50 dark:bg-transparent`}>
        <div className="flex items-center gap-3 min-w-0">
          {/* Ícone e cor do Financeiro, iguais aos do card e da aba no BM-Master (src/utils/apps.ts de lá) */}
          <div className="w-9 h-9 rounded-xl bg-amber-600 text-white flex items-center justify-center shadow-md shrink-0">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div className={rec ? 'hidden' : 'min-w-0'}>
            <h1 className="text-sm font-bold text-stone-900 dark:text-white leading-tight truncate">BM-Financeiro</h1>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 truncate">Receber, pagar e caixa</p>
          </div>
        </div>
        <button
          onClick={() => setMobileAberto(false)}
          title="Fechar menu lateral"
          className="lg:hidden p-1.5 rounded-lg text-stone-500 hover:text-stone-900 dark:text-stone-400 dark:hover:text-white hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Navegação */}
      <div className="flex-1 overflow-y-auto py-4">
        {(restrito ? GRUPOS.map((g) => ({ ...g, itens: g.itens.filter((x) => !!x.href && TELAS_CAIXA.includes(x.href)) })).filter((g) => g.itens.length) : GRUPOS)
          .map((g) => ({ ...g, itens: opcoes ? g.itens.filter((x) => !x.href || opcoes.includes(x.href)) : g.itens }))
          .filter((g) => g.itens.length)
          .map((g, i) => (
          <div key={g.titulo} className={i ? 'pt-3' : ''}>
            {rec ? (
              i ? <div className="mx-4 mb-2 border-t border-stone-200 dark:border-stone-800" /> : null
            ) : (
              <div className="px-4 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-blue-500 dark:text-blue-400">{g.titulo}</div>
            )}
            {g.itens.map(({ name, icon: Icon, href, externo, sigla }) => {
              const ativo = !!href && pathname.startsWith(href);
              const classe = `relative w-full flex items-center ${rec ? 'justify-center' : 'pl-4 pr-9'} py-[11px] text-left transition-colors group border-l-2 cursor-pointer ${
                ativo
                  ? 'border-blue-600 bg-blue-50 text-blue-700 font-semibold dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                  : 'border-transparent text-stone-600 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800/70 dark:hover:text-white'
              }`;
              const miolo = (
                <div className="flex items-center gap-3 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 transition-transform group-hover:scale-110 ${
                      ativo ? 'text-blue-600 dark:text-blue-300' : 'text-stone-400 group-hover:text-blue-600 dark:group-hover:text-blue-400'
                    }`}
                  />
                  {!rec && <div className="text-xs truncate">{name}</div>}
                </div>
              );
              return externo ? (
                <button key={externo} type="button" onClick={() => abrirExterno(externo, sigla, name)} title={name} data-dica-desc="Abre numa nova aba, já logado" className={classe}>
                  {miolo}
                  {!rec && <ExternalLink className="absolute right-4 w-3 h-3 text-stone-300 dark:text-stone-600 group-hover:text-blue-500" />}
                </button>
              ) : (
                <Link key={href} href={href!} onClick={() => setMobileAberto(false)} title={rec ? name : undefined} className={classe}>
                  {miolo}
                </Link>
              );
            })}
          </div>
        ))}
      </div>

      {/* Usuário, tema e sair */}
      <div className={`p-3 border-t border-stone-200 dark:border-stone-800/80 flex ${rec ? 'flex-col' : ''} items-center justify-between gap-2 bg-stone-50 dark:bg-stone-950/60`}>
        <div className="flex items-center gap-2.5 min-w-0" title={rec ? userName : undefined}>
          <div className="w-8 h-8 rounded-lg bg-stone-100 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-300 flex items-center justify-center font-semibold text-xs shrink-0">
            {userName ? userName.charAt(0).toUpperCase() : <User className="w-4 h-4" />}
          </div>
          <div className={rec ? 'hidden' : 'min-w-0'}>
            <div className="text-xs font-semibold text-stone-900 dark:text-white truncate leading-tight">{userName || 'Usuário'}</div>
            <div className="text-[10px] text-stone-500 dark:text-stone-400 truncate mt-0.5">Conectado</div>
          </div>
        </div>
        <div className={`flex ${rec ? 'flex-col' : ''} items-center gap-1 shrink-0`}>
          <button
            onClick={toggleTheme}
            title={theme === 'light' ? 'Ativar modo escuro' : 'Ativar modo claro'}
            className="p-1.5 rounded-lg text-stone-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:text-blue-400 dark:hover:bg-blue-950/50 transition-colors cursor-pointer shrink-0"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          <button
            onClick={handleLogout}
            title="Encerrar sessão"
            className="p-1.5 rounded-lg text-stone-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:text-rose-400 dark:hover:bg-rose-950/50 transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Abrir o menu no mobile */}
      <button
        onClick={() => setMobileAberto(true)}
        title="Abrir menu de navegação"
        className="lg:hidden fixed top-4 left-4 z-30 p-2 rounded-xl bg-white dark:bg-stone-900 text-stone-600 dark:text-stone-300 border border-stone-200 dark:border-stone-700 shadow-sm cursor-pointer"
      >
        <Menu className="w-5 h-5" />
      </button>

      {/* Sidebar fixa no desktop */}
      <aside className={`hidden lg:flex flex-col ${recolhido ? 'w-16' : 'w-64'} fixed top-0 left-0 h-screen z-30 transition-[width] duration-200`}>
        {conteudo(recolhido)}
        <button
          type="button"
          onClick={alternar}
          title={recolhido ? 'Abrir o menu' : 'Esconder o menu'}
          className="absolute -right-1 top-1/2 -translate-y-1/2 w-2 h-14 rounded-full flex items-center justify-center bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-stone-500 hover:text-blue-600 dark:text-stone-400 dark:hover:text-blue-400 shadow-sm cursor-pointer"
        >
          {recolhido ? <ChevronRight className="w-2.5 h-2.5 shrink-0" strokeWidth={3} /> : <ChevronLeft className="w-2.5 h-2.5 shrink-0" strokeWidth={3} />}
        </button>
      </aside>

      {/* Drawer no mobile */}
      {mobileAberto && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-stone-950/70 backdrop-blur-xs" onClick={() => setMobileAberto(false)} aria-hidden="true" />
          <div className="relative flex-1 flex flex-col max-w-xs w-full h-full shadow-2xl z-10">{conteudo(false)}</div>
        </div>
      )}

      {erro && <AvisoErro mensagem={erro} onFechar={() => setErro('')} />}
    </>
  );
}
