import type { Request, Response } from 'express';
import { getIronSession } from 'iron-session';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { sessionOptions, SessionData, VALIDADE_MANTER_S } from './session.js';
import { masterPool, dbConfig } from './db.js';

// Login do ERP, usado pela tela de login (/api/login) e pela entrada vinda do Master (/api/entrar):
// sys_usuarios.login + senha_hash (bcrypt; aceita legado texto/md5/sha e converte; senha vazia = primeiro acesso)
const EMPRESA_PADRAO = Number(process.env.ID_EMPRESA) || 1;

const ehBcrypt = (hash: string) => /^\$2[aby]\$/.test(hash);

function senhaConfere(digitada: string, gravada: string): boolean {
  if (!gravada.trim()) return false;
  if (ehBcrypt(gravada)) {
    try {
      if (bcrypt.compareSync(digitada, gravada)) return true;
    } catch {
      // segue para os demais formatos
    }
  }
  if (digitada === gravada) return true;
  return ['md5', 'sha256', 'sha1'].some((alg) => crypto.createHash(alg).update(digitada).digest('hex') === gravada.toLowerCase());
}

const SQL_USUARIO = `
  SELECT u.id, u.login, u.senha_hash, u.empresa_id, u.nivel,
         (SELECT p.nome FROM sys_perfis p WHERE p.id = u.perfil_id) AS perfil
    FROM sys_usuarios u
   WHERE u.ativo = 1 AND LOWER(TRIM(u.login)) = ? LIMIT 1`;

// edicao 'lite' (sys_grupos.config, marcada no Master em Grupos): o grupo usa o BM-ERP Lite (erp-lite), não os módulos
const SQL_FILIAL = `
  SELECT e.id, COALESCE(NULLIF(e.nome_fantasia, ''), e.razao_social) AS nome, e.grupo_id, g.nome AS grupo_nome,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(g.config), g.config, '{}'), '$.edicao')) AS edicao
    FROM sys_empresas e LEFT JOIN sys_grupos g ON g.id = e.grupo_id`;

export type Filial = { id: number; nome: string; grupo_id: number; grupo_nome: string | null; edicao: string | null };

/** Erro de acesso: a mensagem vai para o usuário */
export class ErroAcesso extends Error {
  constructor(public status: number, mensagem: string) {
    super(mensagem);
  }
}

/**
 * Filiais em que o usuário pode entrar (sys_usuarios_empresas). Sem nenhuma: a empresa do próprio usuário
 * quando ela existe em sys_empresas (a 0 é a de demonstração); senão, a padrão do .env.
 */
async function filiaisDo(u: any): Promise<Filial[]> {
  const [lista]: any = await masterPool.query(
    `${SQL_FILIAL} JOIN sys_usuarios_empresas ue ON ue.empresa_id = e.id WHERE ue.usuario_id = ? AND COALESCE(e.ativo, 1) = 1 ORDER BY e.id`,
    [u.id],
  );
  if (lista.length) return lista;
  const [propria]: any = await masterPool.query(`${SQL_FILIAL} WHERE e.id = ?`, [u.empresa_id]);
  if (propria.length) return propria;
  const [padrao]: any = await masterPool.query(`${SQL_FILIAL} WHERE e.id = ?`, [EMPRESA_PADRAO]);
  return padrao;
}

/** Confere usuário e senha (grava a senha no primeiro acesso) e devolve o usuário e as filiais liberadas */
export async function autenticar(login: string, senha: string): Promise<{ u: any; filiais: Filial[] }> {
  if (!login) throw new ErroAcesso(400, 'Informe o seu usuário.');
  const [rows]: any = await masterPool.query(SQL_USUARIO, [login.toLowerCase()]);
  if (!rows.length) throw new ErroAcesso(401, `O usuário "${login}" não foi localizado ou está inativo.`);

  const u = rows[0];
  const gravada = String(u.senha_hash ?? '');
  if (!gravada.trim() || gravada.toUpperCase() === 'NULL') {
    // Senha em branco no banco = primeiro acesso: grava o que foi digitado em bcrypt
    if (senha.trim().length < 4) throw new ErroAcesso(401, 'Primeiro acesso: defina uma senha com pelo menos 4 caracteres.');
    await masterPool.query('UPDATE sys_usuarios SET senha_hash = ? WHERE id = ?', [bcrypt.hashSync(senha, 10), u.id]);
  } else {
    if (!senhaConfere(senha, gravada)) throw new ErroAcesso(401, 'Usuário/senha inválido(s).');
    // Senha em formato legado passa para bcrypt
    if (!ehBcrypt(gravada)) await masterPool.query('UPDATE sys_usuarios SET senha_hash = ? WHERE id = ?', [bcrypt.hashSync(senha, 10), u.id]).catch(() => {});
  }
  const todas = await filiaisDo(u);
  const filiais = todas.filter((f) => f.edicao !== 'lite');
  if (todas.length && !filiais.length) throw new ErroAcesso(403, 'Sua empresa usa o BM-ERP Lite: entre por ele.');
  if (!filiais.length) throw new ErroAcesso(403, 'Nenhuma empresa liberada para este usuário.');
  return { u, filiais };
}

/** Abre a sessão do financeiro na filial escolhida */
export async function abrirSessao(req: Request, res: Response, u: any, f: Filial, manter = false) {
  await masterPool.query('UPDATE sys_usuarios SET ultimo_acesso = NOW() WHERE id = ?', [u.id]).catch(() => {});
  // manter: o cookie e o selo valem 30 dias (desligado, o padrão do iron-session)
  const opcoes = manter ? { ...sessionOptions, ttl: VALIDADE_MANTER_S, cookieOptions: { ...sessionOptions.cookieOptions, maxAge: VALIDADE_MANTER_S } } : sessionOptions;
  const session = await getIronSession<SessionData>(req, res, opcoes);
  session.userId = Number(u.id);
  session.userName = String(u.login);
  session.empresaId = Number(f.id);
  session.empresaNome = f.nome || `Empresa ${f.id}`;
  session.grupoId = Number(f.grupo_id);
  session.grupoNome = f.grupo_nome || `Grupo ${f.grupo_id}`;
  session.perfil = u.perfil || '';
  // sys_usuarios.nivel (super, admin, user): só admin/super liberam divergência da entrada fora da tolerância
  session.role = String(u.nivel || 'user');
  session.isLoggedIn = true;
  session.dbConfig = dbConfig;
  await session.save();
  return session;
}
