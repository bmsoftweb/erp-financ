# Histórico de versões

Mais recente primeiro. PATCH a cada envio ao GitHub; MAJOR/MINOR só quando pedido.

## 0.1.14 — 2026-12-14

- Entrada (login e link do Master): o banco do login é procurado sempre a partir do banco padrão. A sessão antiga do navegador ("Manter Conectado" de um banco que não existe mais, como o bmerp_000000) não derruba mais a entrada com "Banco de dados indisponível".
- Banco padrão do ERP passa a ser o bmerp_000001.

## 0.1.13 — 2026-12-10

- Login: "Manter Conectado" (sessão de 30 dias, até Sair), o último usuário já preenchido e a senha lembrada cifrada pelo servidor (o campo mostra só pontinhos; senha trocada pede de novo). Campos que o navegador reconhece para salvar a senha.
- Saiu o "Lembrar neste dispositivo" (guardava a senha só em base64).

## 0.1.12 — 2026-12-10

- Menu e acesso pelo perfil do BM-Master (perfis por grupo): o operador só vê e abre as opções do menu que o perfil libera; sem o módulo no perfil, não entra.
- Permissões por perfil: só os perfis do grupo da sessão.

## 0.1.11 — 2026-12-10

- Entrada automática (`/api/entrar`): aceita `ir=/<tela>` e abre o módulo direto nela (cards de tela do organograma do Master).

## 0.1.10 — 2026-12-10

- Modo claro/escuro: Rotinas Bancárias abre o BM-Bancos no mesmo modo do Financeiro (`comTema` em `lib/api.ts`).

## 0.1.9 — 2026-12-10

- Banco do ERP por login (server/banco.ts, igual nos módulos): login e entrada pelo Master gravam o banco do usuário na sessão e todas as rotas /api consultam esse banco.
- Link público do boleto leva o banco no token; chamadas dos outros módulos mandam a empresa como banco:id; caches por banco.

## 0.1.8 — 2026-12-08

- Acesso por módulo: o login, a entrada pelo BM-Master e a sessão já aberta conferem se o módulo está liberado para a empresa (`sys_empresas_modulos`, no BM-Master) e, para o operador, também para o usuário (`sys_usuarios_modulos`). Nada marcado = liberado; o super sempre entra.
- Pesquisa de produtos: a coluna Disponível não soma mais as localizações virtuais (avarias) nem as de terceiros.

## 0.1.7 — 2026-12-07

- Comentário do login com o nome novo do BM-ERP Lite (erp-lite). Nada muda no uso.

## 0.1.6 — 2026-12-07

- Prorrogar parcela com boleto: o novo vencimento vai ao BM-Bancos na hora (antes ficava na fila até a rodada seguinte).
- Consulta de Pix: os 100 mais novos que valem ou venceram há menos de 30 dias (antes os 100 mais antigos em aberto, e Pix esquecidos escondiam os novos).
- Data e hora da cobrança Pix, da Integração bancária, da Régua e das Mensagens sempre no horário de Brasília, qualquer que seja o fuso do servidor.
- Título da venda paga em dinheiro com troco: o valor a receber é o da venda, sem o troco.
- Login: usuário de grupo com a edição Lite (marcada no BM-Master em Grupos, `sys_grupos.config.edicao`) não entra mais neste módulo e é avisado para usar o BM-ERP Lite. Grupo sem a marca entra como antes.

## 0.1.5 — 2026-12-02

- Título da venda (erp-vendas): as parcelas em Boleto usam o banco escolhido na venda (`ven_vendas.conta_boleto_id`, que vem
  do plano de pagamento ou do pedido); sem ele, continua a conta padrão da forma Boleto.

## 0.1.4 — 2026-11-30

- O concentrador bancário (erp-bancos) passa a se chamar "BM-Bancos": subtítulos de Integração bancária e Conciliação
  bancária, textos dessas telas, cobrança da parcela e mensagens de erro.

## 0.1.3 — 2026-11-30

- Menu: opção "Rotinas Bancárias" (grupo Financeiro), que abre o BMBancos (erp-bancos) já logado, como o erp-vendas abre o
  erp-nfe; dentro do Master abre numa aba dele. Precisa de `BANCOS_URL` e `BANCOS_SECRET` no .env e do erp-bancos com a
  entrada por link (`POST /api/sessao/renovar`).

## 0.1.2 — 2026-11-29

- Caixa (operador): permissão `operador_caixa` (não vale para admin/super); o operador vê só Caixa e Contas a receber, sem Novo título, Cancelar, Compensar nem anexar.
- Computador de caixa: o admin vincula o navegador a um caixa físico na tela Caixa ("Vincular este computador"); abertura, baixas, suprimento, sangria e fechamento do operador ficam presos a ele, e sem caixa vinculado o operador não baixa. Tabela `fin_caixa_terminais` (migration `20261125_002_fin_caixa_terminais`).
- Caixa (espécies): a sangria escolhe a espécie que sai; o fechamento é por espécie (Esperado × Contado) com conferência dos comprovantes de cartão, e só a diferença do dinheiro vira Quebra de caixa. Coluna `fin_movimentos.forma_pagamento_id` (migration `20261125_003_fin_especies_caixa`).
- Caixa (tela): o detalhe da sessão abre em aba de tela cheia; Operador e Fechado por mostram o nome em vez do login.
- Baixa em conta tipo caixa: o dinheiro entra no próprio dia do pagamento, sem o D+n da forma, também na baixa em lote e no estorno.
- Contas a receber: colunas "Já baixado" e "Juros" (do dia); a coluna de marcar virou "Baixar", fixa à esquerda; no tema escuro a linha selecionada fica opaca sob as colunas fixas.
- Dev: `server/seed-2026.ts` popula 2026 no grupo 0 dia útil a dia útil pelos serviços das telas (documentos "SD").

## 0.1.1 — 2026-11-25

- Integração com erp-vendas e erp-compras: venda com nota autorizada vira conta a receber e nota de entrada lançada vira
  conta a pagar; cancelar a nota da venda ou estornar a entrada é recusado se alguma parcela já foi baixada e, se não,
  cancela o título. O que não chegou com o financeiro fora do ar é acertado na rodada automática.
- Parcelas "Sem pagamento" (NFC-e dos 180 dias) não viram conta a receber.
- Primeiro envio ao GitHub.

## 0.1.0 — 2026-11-24

- Criação do app (fase 1): contas a receber e a pagar com títulos, parcelas e rateio obrigatório (conta × centro, 100%).
- Baixa total, parcial e em lote com multa, juros e desconto proporcionais, cálculo inverso, dispensa de encargos,
  tarifa, crédito do cliente/adiantamento e excedente; estorno da última baixa.
- Prorrogação, cancelamento de título, aprovação de pagamentos, período fechado e auditoria.
- API para erp-vendas/erp-compras (criação idempotente por origem, cancelamento, situação da pessoa).
- Cadastros: plano de contas, centros de custo, contas financeiras, formas de pagamento e parâmetros (com criação dos cadastros padrão).
- Painel com vencidos, a vencer, saldos das contas e pagamentos aguardando aprovação.
- Renegociação das parcelas marcadas (mesma pessoa) em um título novo, com dispensa de encargos; desfazer devolve as parcelas originais.
- Compensação de parcela a receber com parcela a pagar da mesma pessoa; o estorno desfaz os dois lados.
- Tela de permissões por perfil e régua de cobrança padrão com os modelos de mensagem (criada em Parâmetros).
- Anexos no título (nota, boleto, comprovante), guardados no Vercel Blob.
- Agenda do contas a pagar: vencimentos do mês em calendário, com vencidos e pagamentos aguardando aprovação.
- Fase 2: movimento de contas com saldo, lançamento direto (tarifa, rendimento, IOF), transferência e estorno de movimento.
- Caixa: abertura com troco, suprimento, sangria e fechamento com contagem; a diferença vira lançamento em Quebra de caixa.
- Conciliação bancária com o extrato do BMBancos: sugestões automáticas, confirmação em lote, conciliação manual com
  oferta de virar regra, linha sem par como lançamento direto ou baixa, desfazer; tela de regras de conciliação.
- Fluxo de caixa (realizado, previsto e projetado; diário, semanal ou mensal; por conta, plano ou centro) com alerta de saldo negativo.
- Relatórios: DRE caixa e competência, aging, extrato por pessoa, baixas, juros e descontos, previsto × realizado.
- Exportação Excel e PDF em todas as listas.
- Fase 3: cobrança da parcela a receber por boleto/bolecode e Pix pelo BMBancos (reemissão com referência nova e baixa
  do boleto antigo; prorrogar, cancelar, renegociar ou quitar fora do banco manda a instrução ao banco).
- Baixa automática: liquidações lidas do BMBancos (Integração bancária › Buscar) e webhook assinado; boleto e Pix
  avisados duas vezes baixam uma vez só. Fila de eventos com retentativa exponencial e reprocessamento.
- Cartão: a parcela do cliente fica quitada e nasce o recebível contra o adquirente, mês a mês, líquido da taxa;
  no repasse a receita entra bruta e a taxa como despesa; antecipação com custo próprio; cadastro de taxas de cartão.
- Fase 4: régua de cobrança por WhatsApp (API oficial da Meta, com modelos aprovados) e email (SMTP da empresa):
  etapas por perfil de cliente, modelos com prévia, agrupamento das parcelas do mesmo cliente no mesmo vencimento,
  valor atualizado com multa e juros do dia, para sozinha quando a parcela é paga, cancelada ou renegociada, e
  respeita o opt-out por canal (inclusive "Sair" respondido no WhatsApp). Rodada automática a cada 15 min em horário
  comercial (Vercel Cron), botão "Rodar agora", histórico de envios e status entregue/lido/respondido pelo webhook.
- Aba Mensagens na janela Cobrar: envio avulso com prévia, histórico da parcela e opt-out do cliente.
- Situação do cliente para o erp-vendas diz se pode vender a prazo e por quê não (bloqueado, atraso, limite).
