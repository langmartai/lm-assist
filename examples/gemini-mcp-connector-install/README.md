# Install the `lm-assist` MCP Connector in Gemini Web

Step-by-step illustrated guide to connecting **Gemini Web** (and Gemini mobile/tablet chats and Scheduled Tasks) to your Windows and Linux machines using `lm-assist`'s dedicated **`gemini` MCP profile** (`https://mcp.langmart.ai/mcp/gemini` — 114 focused, non-Claude tools).

> **About the screenshots:** captured from a live deployment with personal account names, emails, avatars, chat history, and unrelated custom connectors masked or omitted.

## Prerequisites

1. **Install and start `lm-assist`** on at least one Windows or Linux machine (`lm-assist start`).
2. **Enroll with LangMart Hub** (`lm-assist login` on the first node, or `lm-assist login <keypack>` on additional nodes) so your machines connect over a single outbound WebSocket with zero inbound ports.
3. **Copy your MCP profile URL** (also copyable with one click from the **Overview** landing page at `http://localhost:3848/`):
   ```text
   https://mcp.langmart.ai/mcp/gemini
   ```
   *(Optional profiles: `/mcp/basic` for compact Core + Sessions, or `/mcp/admin` for every tool and plugin.)*

---

## Step 1 — Open Gemini Web Connectors

In Gemini Web, navigate to **Settings → Customize → Connectors**, or open [`https://gemini.google.com/customize/connectors`](https://gemini.google.com/customize/connectors) directly.

Click the **`+ Custom`** button in the top-right corner next to the search box:

![Gemini Web Connectors page showing the + Custom button in the top right](./step1-connectors-page-masked.png)

---

## Step 2 — Enter Your `lm-assist` MCP Server URL

In the **Connect to an MCP server** dialog:

1. Paste your profile-scoped MCP Server URL into **MCP Server URL**:
   ```text
   https://mcp.langmart.ai/mcp/gemini
   ```
2. Leave **Additional settings** (`OAuth Client ID` / `OAuth client secret`) collapsed/blank — LangMart Hub uses standard OAuth automatically.
3. Click **Next** to continue. *(Shown below with an already-connected URL; on a fresh account, **Next** activates in blue and starts the Hub OAuth flow.)*

![Connect to an MCP server dialog with https://mcp.langmart.ai/mcp/gemini entered](./step2-add-connector-dialog-masked.png)

---

## Step 3 — Authorize via Hub OAuth & Configure Tool Permissions

Complete the one-time LangMart Hub OAuth approval in the browser popup. Once connected, **`Lm Assist`** (`@Lm Assist`) appears under **Custom apps** on the Connectors page.

Click **`Lm Assist`** to open its **Available actions** panel:

- Review the loaded tool count (e.g., `114` tools on the `gemini` profile).
- Set frequently used engineering tools (`List projects`, `Mcp profile`, `Terminal list`/`capture`/`send`, `Github query`/`mutate`, `Colab query`/`mutate`, etc.) to **Allow** for smooth autonomous runs, or keep **Ask** on destructive operations.
- After upgrading `lm-assist` or adding tools, open the **`...`** menu next to **Disconnect** to refresh/sync the connector schema.

![Lm Assist connector details showing @Lm Assist handle and Available actions set to Allow](./step3-connector-details-masked.png)

---

## Step 4 — Start a Chat with `@Lm Assist bootstrap`

Open a new chat (or Scheduled Task) at [`https://gemini.google.com/app`](https://gemini.google.com/app), type **`@Lm`**, and pick **`Lm Assist`** from the **Connectors** menu:

![Gemini chat composer typing @Lm with Lm Assist appearing under Connectors](./step4-chat-mention-masked.png)

Then send:

```text
@Lm Assist bootstrap
```

`bootstrap()` loads the Gemini/Antigravity autonomous engineering playbooks and automatically lists your 5 most recent local Antigravity sessions so you can resume desktop IDE work directly from Gemini chat or mobile.

---

## Quick Verification & Troubleshooting

| Symptom | Fix |
|---|---|
| **`Next` button stays disabled** | Ensure the URL uses `https://` with no trailing space and is not already connected on this Google account. |
| **Tools seem stale after an upgrade** | Open **Connectors → Lm Assist → `...`** to resync the connector tool list, or verify `GET /mcp-tools/profile` on your node. |
| **No nodes / host offline** | Run `lm-assist status` on your machine and confirm the **Overview** page (`http://localhost:3848/`) shows **Hub Connected**. |
| **Want full autonomous prompt recipe?** | See [`docs/gemini-autonomy-workflow.md`](../../docs/gemini-autonomy-workflow.md). |

---

## Related Docs

- [Gemini Autonomous Engineering Workflow (`gemini` profile)](../../docs/gemini-autonomy-workflow.md)
- [MCP Connector Architecture & Profiles](../../docs/mcp-connector.md)
- [Claude Web / Desktop MCP Connector Install](../mcp-connector-install/README.md)
- [Back to Examples Index](../README.md)
