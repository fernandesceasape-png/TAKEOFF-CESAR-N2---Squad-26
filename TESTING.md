# 🧪 Testes — LogiTwin 2026.2

Checklist rápido para validar a mudança antes do PR. Use Node 24.22.1. Instalação e execução detalhadas estão no [README.md](./README.md).

Execute cada bloco a partir da raiz do repositório.

## Backend alterado

Pare o backend e rode:

```bash
cd simulation-engine/backend_logitwin_2
npm test
```

Todos os testes devem passar (`fail 0`).

Se mexeu em dados, parâmetros ou regras de capacidade, rode também:

```bash
npm run audit:data
```

Ele termina com código `1` por causa das inconsistências conhecidas dos dados de exemplo. Confira se são os cinco `OVER_CAPACITY` por fonte.

## Frontend alterado

```bash
cd frontend-dashboard/frontend_logitwin_2
npm run type-check
node --test src/lib/*.test.mjs
npm run build
```

O `type-check` deve terminar sem erros, os testes com `fail 0` e o build com `Compiled successfully`.

## Sempre: confira se o sistema sobe

Em dois terminais:

**Terminal 1 — backend:**

```bash
cd simulation-engine/backend_logitwin_2
npm start
```

**Terminal 2 — frontend:**

```bash
cd frontend-dashboard/frontend_logitwin_2
npm run dev
```

Abra `http://localhost:3000` e confirme que o dashboard carrega e navega sem erro.

## Tudo passou?

Se os testes da área alterada passaram e o site subiu normalmente, a mudança está pronta para o PR. Volte ao **passo 5** do [CONTRIBUTING.md](./CONTRIBUTING.md#5-adicione-os-arquivos-alterados).

> Mudança somente de documentação? Não precisa rodar as suítes; revise os links e o diff. Testes passando reduzem muito o risco, mas não substituem a revisão do PR.