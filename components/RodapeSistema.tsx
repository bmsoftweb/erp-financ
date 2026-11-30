
import React, { useEffect, useState } from 'react';
import type { Terminal } from '@/components/LayoutApp';

interface Info {
  base?: string;
  grupo?: string;
  empresa?: string;
  usuario?: string;
}

// Uma leitura por login: o rodapé aparece em todas as telas
let cache: Promise<Info> | null = null;
/** Chamado no login: outra filial (ou outro usuário) sem recarregar a página */
export const esquecerRodape = () => {
  cache = null;
};
const ler = () =>
  (cache ??= fetch('/api/user')
    .then((r) => (r.ok ? r.json() : {}))
    .then((u: any): Info => ({ base: u.dbConfig?.database, grupo: u.grupoNome, empresa: u.empresaNome, usuario: u.userName }))
    .catch(() => ({})));

const desde = (v: string) => new Date(v).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Barra de status do pé da tela, igual à do Romaneio: versão, base, grupo, filial, usuário e, no computador de caixa, o caixa */
export const RodapeSistema: React.FC<{ terminal?: Terminal | null }> = ({ terminal }) => {
  const [info, setInfo] = useState<Info>({});
  useEffect(() => {
    let vivo = true;
    ler().then((i) => vivo && setInfo(i));
    return () => {
      vivo = false;
    };
  }, []);

  return (
    <footer className="h-6 shrink-0 px-4 flex items-center gap-4 overflow-hidden whitespace-nowrap border-t border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 text-[10px] text-stone-500 dark:text-stone-400">
      <span>Versão {__APP_VERSION__}</span>
      {info.base && <span>Base: {info.base}</span>}
      {info.grupo && <span className="truncate">Grupo: {info.grupo}</span>}
      {info.empresa && <span className="truncate">Filial: {info.empresa}</span>}
      {info.usuario && <span className="truncate">Usuário: {info.usuario}</span>}
      {terminal && (
        <span className="truncate flex items-center gap-1.5" title={terminal.sessao ? `Sessão #${terminal.sessao.id}` : 'Nenhuma sessão aberta neste caixa'}>
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${terminal.sessao ? 'bg-emerald-500' : 'bg-amber-500'}`} />
          Caixa: {terminal.conta_nome}{terminal.nome ? ` (${terminal.nome})` : ''} ·{' '}
          {terminal.sessao ? (
            <span className="text-emerald-700 dark:text-emerald-400">aberto desde {desde(terminal.sessao.aberto_em)}{terminal.sessao.operador ? ` · ${terminal.sessao.operador}` : ''}</span>
          ) : (
            <span className="text-amber-700 dark:text-amber-400">fechado</span>
          )}
        </span>
      )}
    </footer>
  );
};
