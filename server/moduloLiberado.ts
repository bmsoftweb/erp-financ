import type { NextFunction, Request, Response } from 'express';
import { getIronSession } from 'iron-session';
import { autenticar, ErroAcesso } from './acessoErp.js';
import { bancoAtual } from './banco.js';
import { masterPool } from './db.js';
import { sessionOptions, SessionData } from './session.js';

/**
 * Módulos liberados no BM-Master: por empresa (sys_empresas_modulos, Configurações da empresa > Módulos) e, para o
 * operador (nivel user), também por usuário (sys_usuarios_modulos). Lista vazia = todos; o super entra em todos.
 * Conferido no login, na entrada pelo Master e a cada requisição da sessão já aberta: pelo endereço direto também não
 * entra. Este arquivo se repete em cada módulo (muda a sigla): mudou a regra, mude em todos e no modulosDoUsuario do erp-master.
 */
const SIGLA = 'FIN'; // sys_modulos.sigla deste app
export const NAO_LIBERADO = 'Este módulo não está liberado para a sua empresa ou para o seu usuário. Fale com o administrador.';

// Liberar o módulo pai libera os de dentro
const liberado = (tabela: string, coluna: string, dono: string) =>
  `(NOT EXISTS (SELECT 1 FROM ${tabela} x WHERE x.${coluna} = ${dono})
    OR EXISTS (SELECT 1 FROM ${tabela} x JOIN sys_modulos m ON x.modulo_id IN (m.id, m.pai_id) WHERE x.${coluna} = ${dono} AND m.sigla = ?))`;
const SQL = `SELECT e.id FROM sys_usuarios u JOIN sys_empresas e ON e.id IN (?)
  WHERE u.id = ? AND (u.nivel = 'super' OR (${liberado('sys_empresas_modulos', 'empresa_id', 'e.id')}
    AND (u.nivel <> 'user' OR ${liberado('sys_usuarios_modulos', 'usuario_id', 'u.id')})))`;

/** Das empresas, as em que o usuário pode usar este módulo */
export async function empresasComModulo(usuarioId: number, empresas: number[]): Promise<number[]> {
  if (!empresas.length) return [];
  try {
    const [l]: any = await masterPool.query(SQL, [empresas, usuarioId, SIGLA, SIGLA]);
    return l.map((x: any) => Number(x.id));
  } catch (err: any) {
    // Antes dos scripts 2026-11-29_usuarios_modulos.sql e 2026-12-08_empresas_modulos.sql do erp-master: todas, como era
    if (err?.code === 'ER_NO_SUCH_TABLE') return empresas;
    throw err;
  }
}

// Sessão aberta: a resposta vale 1 minuto, para não consultar o banco a cada requisição
const cache = new Map<string, { ate: number; ok: boolean }>();

/** O usuário pode usar este módulo na empresa da sessão? */
export async function moduloLiberado(usuarioId: number, empresaId: number): Promise<boolean> {
  const chave = `${bancoAtual()}:${usuarioId}:${empresaId}`; // o mesmo id existe em cada banco
  const c = cache.get(chave);
  if (c && c.ate > Date.now()) return c.ok;
  const ok = (await empresasComModulo(usuarioId, [empresaId])).length > 0;
  cache.set(chave, { ate: Date.now() + 60_000, ok });
  return ok;
}

/** Só as filiais com o módulo liberado; nenhuma = recusa o acesso */
export async function soComModulo<T extends { id: number }>(usuarioId: number, filiais: T[]): Promise<T[]> {
  const ids = await empresasComModulo(usuarioId, filiais.map((f) => Number(f.id)));
  const liberadas = filiais.filter((f) => ids.includes(Number(f.id)));
  if (!liberadas.length) throw new ErroAcesso(403, NAO_LIBERADO);
  return liberadas;
}

/** O autenticar do ERP, só com as filiais em que o módulo está liberado */
export async function autenticarNoModulo(login: string, senha: string) {
  const { u, filiais } = await autenticar(login, senha);
  return { u, filiais: await soComModulo(Number(u.id), filiais) };
}

// Entrar e sair não dependem da sessão aberta
const LIVRES = ['/login', '/entrar', '/logout'];

/** Antes das rotas /api: sessão aberta numa empresa que perdeu o módulo é encerrada (401: a tela volta ao login) */
export async function conferirModulo(req: Request, res: Response, next: NextFunction) {
  if (LIVRES.includes(req.path)) return next();
  try {
    const s = await getIronSession<SessionData>(req, res, sessionOptions);
    if (!s.isLoggedIn || (await moduloLiberado(Number(s.userId), Number(s.empresaId)))) return next();
    s.destroy();
    return res.status(401).json({ isLoggedIn: false, error: NAO_LIBERADO });
  } catch (err) {
    console.error('Módulo liberado:', err);
    return res.status(503).json({ error: 'Não foi possível conferir o acesso ao módulo. Tente novamente.' });
  }
}
