import type { Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { getIronSession } from 'iron-session';
import { bancoAtual, comBanco, lerRef } from './banco.js';
import { sessionOptions, SessionData } from './session.js';

/** Erro com status HTTP: a mensagem vai para o usuário; codigo diz à tela o que perguntar antes de repetir */
export class ErroHttp extends Error {
  constructor(public status: number, mensagem: string, public codigo?: string) {
    super(mensagem);
  }
}

export const falha = (mensagem: string, status = 400, codigo?: string): never => {
  throw new ErroHttp(status, mensagem, codigo);
};

/**
 * Handler com sessão obrigatória. O retorno vira JSON; ErroHttp vira { error } com o status dele.
 * FK impedindo exclusão sai como 409 com mensagem legível.
 */
export const rota =
  (fn: (req: Request, res: Response, s: SessionData) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      const s = await getIronSession<SessionData>(req, res, sessionOptions);
      if (!s.isLoggedIn) return void res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
      const r = await fn(req, res, s);
      if (!res.headersSent) res.json(r ?? { success: true });
    } catch (e: any) {
      responderErro(res, e);
    }
  };

/**
 * Handler para a tela (sessão) ou para outro módulo do ERP (erp-vendas, erp-compras): servidor a servidor, com
 * `Authorization: Bearer <FINANC_CHAVE_API>` e a empresa em `X-Empresa-Id`. Sem a chave no .env, só a sessão vale.
 */
export const rotaModulo =
  (fn: (req: Request, res: Response, s: SessionData) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      const chave = process.env.FINANC_CHAVE_API;
      const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''))?.[1];
      let s: SessionData;
      let banco = bancoAtual();
      if (bearer) {
        if (!chave || chave.length < 32 || !iguais(bearer, chave)) return void res.status(401).json({ error: 'Chave de API inválida.' });
        // Empresa de outro banco vem como "bmerp_999999:123" (refBanco de quem chama)
        const ref = lerRef(req.headers['x-empresa-id']);
        const empresa = ref.id;
        if (!Number.isInteger(empresa) || empresa < 0) return void res.status(400).json({ error: 'Informe a empresa em X-Empresa-Id.' });
        banco = ref.banco ?? banco;
        const usuario = Number(req.headers['x-usuario-id']) || undefined;
        s = { isLoggedIn: true, empresaId: empresa, userId: usuario, userName: 'sistema', role: 'sistema' };
      } else {
        s = await getIronSession<SessionData>(req, res, sessionOptions);
        if (!s.isLoggedIn) return void res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
      }
      const r = await comBanco(banco, () => fn(req, res, s));
      if (!res.headersSent) res.json(r ?? { success: true });
    } catch (e: any) {
      responderErro(res, e);
    }
  };

/** Comparação em tempo constante (chave de API e assinatura de webhook) */
export function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Handler sem sessão (link público da cotação): quem autentica é o próprio handler */
export const rotaPublica =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      const r = await fn(req, res);
      if (!res.headersSent) res.json(r ?? { success: true });
    } catch (e: any) {
      responderErro(res, e);
    }
  };

export function responderErro(res: Response, e: any) {
  if (res.headersSent) return;
  if (e instanceof ErroHttp) return void res.status(e.status).json({ error: e.message, codigo: e.codigo });
  if (e?.code === 'ER_ROW_IS_REFERENCED_2') return void res.status(409).json({ error: 'Registro em uso por outro cadastro: não pode ser excluído.' });
  console.error(e);
  res.status(500).json({ error: e?.message || 'Erro interno do servidor.' });
}

/** Data ISO (aaaa-mm-dd) válida ou falha */
export function dataIso(v: unknown, campo: string): string {
  const s = String(v ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!m || !d || d.getMonth() !== Number(m[2]) - 1) falha(`${campo}: data inválida.`);
  return s;
}

/** Inteiro positivo ou null */
export const idOuNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : falha('Identificador inválido.'));
