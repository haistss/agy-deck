# agy-deck

Plugin **Elgato Stream Deck SDK v2** para exibir e acompanhar as cotas do **Google Antigravity (`agy`)** com suporte a **múltiplas contas isoladas**, desenhado para o **Stream Deck XL (32 teclas — grade 8×4)** — configurado 100% pela UI do Stream Deck, sem abrir terminal e sem gravar credenciais em disco no WSL.

## Recursos

- **Login 100% na UI do Stream Deck (zero terminal):** escolha **Google** ou **Enterprise SSO** direto no Property Inspector; o navegador abre automaticamente e você cola o código de autorização na própria UI.
- **Múltiplas contas com isolamento real (sem Docker Desktop):**
  - Distro WSL2 leve e dedicada (`agy-deck`, baseada em **Ubuntu Base 24.04 ~29 MB**, `systemd=false`, `appendWindowsPath=false`).
  - Cada conta roda em namespaces Linux isolados via `unshare --mount --pid --fork --mount-proc --uts --ipc`.
  - **Zero disco no WSL (`tmpfs` RAM-only):** `/root`, `/tmp` e `/run` são montados exclusivamente em RAM e evaporam ao fim de cada execução.
- **Cofre Criptografado do Windows (DPAPI):** as sessões (~1 KB) são protegidas via `ProtectedData.Protect(..., CurrentUser)` em `%APPDATA%\agy-deck\vault\<id>.dpapi`, com cache em memória para refreshes rápidos.
- **Tiles SVG retina (144×144 px) com animações suaves (`ease-out cubic`):**
  - Os números e barras de progresso animam subindo/descendo a partir do último valor;
  - Código de cor automático (verde `≥ 50%`, âmbar `20–49%`, vermelho `< 20%`), faixa colorida por conta na base da tecla e contagem regressiva até o reset (`↻ 6d 12h`);
  - Feedback visual imediato ao apertar a tecla (`loading` → valor atualizado + check verde nativo `showOk`).
- **3 ações prontas para o Stream Deck XL:**
  1. **Quota Tile** — cota detalhada de uma conta + grupo de modelos + janela (`5h`, `7d`, etc.).
  2. **Account Summary** — cabeçalho da linha (Coluna 1) mostrando nome da conta + menor cota restante entre todos os grupos.
  3. **Refresh All Quotas** — atualiza todas as contas e exibe o horário da última sincronização.

## Layout sugerido no Stream Deck XL (8 × 4 = 32 teclas)

| Linha | Col 1 | Col 2 | Col 3 | Col 4 | Col 5 | Col 6–7 | Col 8 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1 (Conta 1)** | Account Summary | Gemini 5h | Gemini 7d | Claude/GPT 5h | Claude/GPT 7d | Livres | — |
| **2 (Conta 2)** | Account Summary | Gemini 5h | Gemini 7d | Claude/GPT 5h | Claude/GPT 7d | Livres | — |
| **3 (Conta 3)** | Account Summary | Gemini 5h | Gemini 7d | Claude/GPT 5h | Claude/GPT 7d | Livres | — |
| **4 (Conta 4)** | Account Summary | Gemini 5h | Gemini 7d | Claude/GPT 5h | Claude/GPT 7d | Livres | **Refresh All** |

## Requisitos (Windows)

- **Elgato Stream Deck** `7.1+`
- **WSL2** habilitado no Windows (`wsl --status`)
- **Bun** (apenas para compilar/empacotar a partir do código-fonte)

## Build e instalação (1 clique duplo)

```bash
bun install
bun run typecheck
bun test
bun run pack
```

O comando `bun run pack` incrementa automaticamente o número de build em `manifest.json` e gera:

```text
dist/com.haistss.agy-deck.streamDeckPlugin
```

1. Dê **clique duplo** em `dist/com.haistss.agy-deck.streamDeckPlugin` no Windows para instalar (ou atualizar in-place).
2. Arraste **Quota Tile** ou **Account Summary** da categoria **Antigravity** para o seu Stream Deck.
3. Na UI da tecla:
   - Clique em **Instalar / Atualizar** (baixa Ubuntu Base ~29 MB, importa a distro `agy-deck` e instala o `agy` oficial + isolador `tmpfs`/PTY).
   - Adicione suas contas em **+ Adicionar** (com nome e cor editáveis) e clique em **Conectar**.

## Scripts úteis

| Script | Descrição |
| :--- | :--- |
| `bun run typecheck` | Verificação estrita TypeScript (`tsc --noEmit`) |
| `bun test` | Executa a suíte de testes unitários |
| `bun run build` | Compila `src/plugin.ts` para `com.haistss.agy-deck.sdPlugin/bin/plugin.js` |
| `bun run pack` | Incrementa versão no manifest, compila e gera `.streamDeckPlugin` |
| `bun run agy-deck doctor` | Verifica o status da distro WSL2 `agy-deck` e do binário `agy` |
