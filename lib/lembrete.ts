// Login: "Manter Conectado", último usuário e senha lembrada (o servidor cifra a senha; aqui só fica o lembrete cifrado).
// Tudo no localStorage deste navegador; Sair não apaga o último usuário nem a senha lembrada.
const CHAVE_MANTER = 'financ_manter';
const CHAVE_LOGIN = 'financ_ultimo_login';
const CHAVE_LEMBRETE = 'financ_lembrete';

/** O acesso ao storage pode lançar exceção (modo privado, bloqueio de cookies) */
function seguro<T>(fn: () => T, padrao: T): T {
  try {
    return fn();
  } catch {
    return padrao;
  }
}

export const manterConectado = () => seguro(() => localStorage.getItem(CHAVE_MANTER) === '1', false);
export const escolherManter = (v: boolean) => seguro(() => localStorage.setItem(CHAVE_MANTER, v ? '1' : '0'), undefined);

/** Último usuário que entrou neste navegador: o login já vem com ele */
export const ultimoLogin = () => seguro(() => localStorage.getItem(CHAVE_LOGIN) || '', '');
export const guardarLogin = (login: string) => seguro(() => localStorage.setItem(CHAVE_LOGIN, login), undefined);

/** Senha lembrada: a senha cifrada pelo servidor, presa ao login. Não se lê; o login manda isto no lugar da senha. */
export const lembreteDe = (login: string): string =>
  seguro(() => {
    const l = JSON.parse(localStorage.getItem(CHAVE_LEMBRETE) || 'null') as { login: string; lembrete: string } | null;
    return l && l.login === login.trim().toLowerCase() ? l.lembrete : '';
  }, '');

export function guardarLembrete(login: string, lembrete: string | null) {
  seguro(() => {
    if (lembrete) localStorage.setItem(CHAVE_LEMBRETE, JSON.stringify({ login: login.trim().toLowerCase(), lembrete }));
    else localStorage.removeItem(CHAVE_LEMBRETE);
  }, undefined);
}
