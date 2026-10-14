# 🤝 Guia de Contribuição — LogiTwin 2026.2

Este guia explica o passo a passo para fazer uma alteração no projeto e enviá-la para a branch `principal`, do clone até o Pull Request aprovado.

---

## 1. Atualize sua branch principal local

Antes de começar qualquer tarefa, garanta que está partindo da versão mais recente do projeto:

```bash
git checkout principal
git pull origin principal
```

## 2. Crie uma branch para a sua tarefa

Nunca trabalhe diretamente na `principal`. Crie uma branch nova, seguindo o padrão de nomenclatura do projeto:

```bash
git checkout -b <tipo>/<nome-da-tarefa>
```

| Tipo | Quando usar | Exemplo |
|---|---|---|
| `feature/` | Nova funcionalidade | `feature/alerta-sla` |
| `fix/` | Correção de bug | `fix/erro-null-simulacao` |
| `chore/` | Configurações, dependências, manutenção | `chore/ajuste-gitignore` |
| `docs/` | Alterações em documentação | `docs/instalacao-readme` |
| `style/` | Ajustes de interface e textos, sem mudar regra de negócio | `style/textos-do-painel` |

> O prefixo da branch segue o tipo do commit principal (`feature/` equivale a `feat`). Na dúvida entre dois prefixos, use o que melhor descreve a maior parte da mudança.

## 3. Faça as alterações necessárias

Edite os arquivos do projeto normalmente no seu editor (VS Code, etc.).

## 4. Teste localmente antes de commitar

Esse passo é **obrigatório** — PRs só são aprovados depois que a squad confirma que o código testado não quebra a `principal` (veja [README.md](./README.md) para instruções completas de instalação e execução).

```bash
# Terminal 1 — Backend
cd simulation-engine/backend_logitwin_2
npm install
npm start

# Terminal 2 — Frontend
cd frontend-dashboard/frontend_logitwin_2
npm install
npm run dev
```

Confirme que tudo sobe sem erro em `http://localhost:3000`.

Se a mudança mexeu no frontend, rode também (não precisa dos servidores no ar):

```bash
cd frontend-dashboard/frontend_logitwin_2
npm run type-check                    # sem saída = sem erros
node src/lib/simulation.test.mjs      # testes da lógica do painel
```

## 5. Adicione os arquivos alterados

```bash
git add <arquivo1> <arquivo2>
```

> Prefira listar os arquivos explicitamente em vez de `git add .`, para não adicionar por engano algo que deveria ser ignorado (ex: `.env` com valores reais).

Se o Git recusar um arquivo dizendo que ele está sendo ignorado (`The following paths are ignored by one of your .gitignore files`), confira se o `.gitignore` não está bloqueando algo que deveria ser versionado (como um `.env.example`) — nesse caso, é preciso adicionar uma exceção com `!` no `.gitignore`.

## 6. Commite seguindo o padrão Conventional Commits

Estrutura: `<emoji> <tipo>(<escopo opcional>): <descrição>`

```bash
git commit -m ":books: docs: adição de pré-requisitos e instalação no README"
```

| Tipo | Uso |
|---|---|
| `feat:` | Nova funcionalidade |
| `fix:` | Correção de bug |
| `chore:` | Configurações, scripts, dependências |
| `docs:` | Documentação |
| `style:` | Ajustes de interface, textos e formatação, sem mudar regra de negócio |
| `refactor:` | Refatoração sem mudar regra de negócio |

Estes são os tipos mais usados, mas a lista não é exaustiva: o padrão Conventional Commits admite outros (`test`, `perf`, `build`, etc.). O escopo entre parênteses é sempre opcional. Lista completa de tipos e emojis: [iuricode/padroes-de-commits](https://github.com/iuricode/padroes-de-commits)

## 7. Envie a branch para o GitHub

```bash
git push origin <tipo>/<nome-da-tarefa>
```

## 8. Abra o Pull Request

No GitHub, abra um Pull Request da sua branch para a `principal`. Na descrição, explique:
- O que foi feito
- Por que foi feito
- Qualquer decisão relevante que quem revisa precisa saber

## 9. Peça revisão (Peer Review obrigatório)

Regras do repositório:

1. **O autor da branch nunca aprova/mergeia o próprio PR** — peça para outro membro da squad revisar e clicar em *Approve*.
2. O PR só é aprovado depois que a squad confirma que o código foi testado localmente e não quebra a `principal`.
3. Para mudanças estruturais pesadas (arquitetura, contratos de API/schema, dependências grandes), marque o instrutor/mentor no PR para um double check antes do merge.

## 10. Merge

Após a aprovação, o PR pode ser mesclado na `principal`. A squad tem autonomia para revisar e mesclar PRs entre si no dia a dia.

---

Dúvidas sobre instalação e execução do projeto? Veja o [README.md](./README.md).