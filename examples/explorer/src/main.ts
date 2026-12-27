import {
  EscrowClient,
  formatAmount,
  networks,
  type Escrow,
} from "../../../sdk/src/index.js";
import { loadHistory, type History } from "./history.js";
import "./styles.css";

const app = document.querySelector<HTMLDivElement>("#app");

if (!app) {
  throw new Error("Explorer root element was not found.");
}

app.innerHTML = `
  <div class="shell">
    <header class="hero">
      <p class="eyebrow">DOCFORUM · ESCROW</p>
      <h1>Know the terms before you rely on an escrow.</h1>
      <p class="lede">
        Inspect the public terms and settlement history recorded on Stellar.
        This explorer is read-only: no wallet, keys, or signing required.
      </p>
      <label class="network-label" for="network">Network
        <select id="network" aria-label="Network">
          <option value="testnet" selected>Stellar testnet</option>
          <option value="mainnet" disabled>Mainnet — unavailable pending security review</option>
        </select>
      </label>
    </header>

    <section class="panel search-panel" aria-labelledby="lookup-title">
      <h2 id="lookup-title">Look up an escrow</h2>
      <form id="lookup-form">
        <label for="contract-id">Contract ID
          <input id="contract-id" required spellcheck="false" autocomplete="off"
            placeholder="C…" />
        </label>
        <label for="escrow-id">Escrow ID
          <input id="escrow-id" required inputmode="numeric" pattern="[0-9]+"
            value="0" />
        </label>
        <button type="submit">Inspect escrow <span aria-hidden="true">→</span></button>
      </form>
      <p class="hint">Only public testnet ledger data is queried. No transaction can be submitted here.</p>
    </section>
    <div id="output" aria-live="polite" aria-busy="false"></div>
  </div>
`;

const form = document.querySelector<HTMLFormElement>("#lookup-form")!;
const contractInput = document.querySelector<HTMLInputElement>("#contract-id")!;
const escrowInput = document.querySelector<HTMLInputElement>("#escrow-id")!;
const output = document.querySelector<HTMLDivElement>("#output")!;

contractInput.value = networks.testnet.contractIds.escrow;
form.addEventListener("submit", (event) => {
  event.preventDefault();
  void inspect();
});

async function inspect(): Promise<void> {
  const contractId = contractInput.value.trim();
  const idText = escrowInput.value.trim();

  if (!/^C[A-Z2-7]{55}$/.test(contractId)) {
    showError("Enter a valid Stellar contract address beginning with C.");
    return;
  }
  if (!/^\d+$/.test(idText)) {
    showError("Escrow ID must be a non-negative integer.");
    return;
  }

  setLoading(true);
  try {
    const client = new EscrowClient({ contractId, network: networks.testnet });
    const escrowId = BigInt(idText);
    let escrow: Escrow | undefined;
    let status: Escrow["status"];

    try {
      escrow = await client.getEscrow(escrowId);
      status = escrow.status;
    } catch {
      // Settled records are reclaimed; their terminal status remains readable.
      status = await client.getStatus(escrowId);
    }

    const [history, tokenInfo] = await Promise.all([
      loadHistory(client, networks.testnet.rpcUrl, escrowId),
      escrow
        ? client.getTokenInfo(escrow.token).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);

    renderResult(escrowId, escrow, status, tokenInfo, history);
  } catch (error) {
    showError(error instanceof Error ? error.message : String(error));
  } finally {
    setLoading(false);
  }
}

function renderResult(
  id: bigint,
  escrow: Escrow | undefined,
  status: Escrow["status"],
  tokenInfo: { symbol: string; decimals: number } | undefined,
  history: History,
): void {
  const safeStatus = escapeHtml(status);
  const statusClass = escapeHtml(status.toLowerCase());

  if (!escrow) {
    output.innerHTML = `
      <section class="panel">
        <div class="result-heading">
          <div><p class="eyebrow">ESCROW #${id}</p><h2>${safeStatus}</h2></div>
          <span class="status ${statusClass}">${safeStatus}</span>
        </div>
        <p class="muted">
          The escrow's full record was reclaimed after settlement. Its terminal
          status remains available on-chain.
        </p>
        ${historyMarkup(history)}
      </section>`;
    return;
  }

  const symbol = tokenInfo?.symbol ?? "unknown token";
  const amount = tokenInfo
    ? `${formatAmount(escrow.amount, tokenInfo.decimals)} ${escapeHtml(symbol)}`
    : `${escrow.amount.toString()} raw token units (metadata unavailable)`;

  output.innerHTML = `
    <section class="panel result">
      <div class="result-heading">
        <div>
          <p class="eyebrow">ESCROW #${id}</p>
          <h2>${escapeHtml(escrow.conditionRef || "Escrow terms")}</h2>
        </div>
        <span class="status ${statusClass}">${safeStatus}</span>
      </div>
      ${warningMarkup(escrow)}
      <dl class="details">
        <div><dt>Payer</dt><dd><code>${escapeHtml(escrow.payer)}</code></dd></div>
        <div><dt>Payee</dt><dd><code>${escapeHtml(escrow.payee)}</code></dd></div>
        <div><dt>Token</dt><dd><code>${escapeHtml(escrow.token)}</code><strong>${escapeHtml(symbol)}</strong>${tokenInfo ? `<small>${tokenInfo.decimals} decimals</small>` : `<small>Token metadata unavailable</small>`}</dd></div>
        <div><dt>Amount</dt><dd><strong>${amount}</strong></dd></div>
        <div><dt>Releaser${escrow.releasers.length === 1 ? "" : "s"}</dt>
          <dd>${escrow.releasers.map((address) => `<code>${escapeHtml(address)}</code>`).join("")}
          <strong>${escrow.threshold} of ${escrow.releasers.length} approvals required</strong></dd></div>
        <div><dt>Refund destination</dt><dd><code>${escapeHtml(escrow.refundTo)}</code></dd></div>
        <div><dt>Refund deadline</dt><dd><strong>${deadlineMarkup(escrow.refundAfter)}</strong></dd></div>
      </dl>
      ${historyMarkup(history)}
    </section>`;
}

function warningMarkup(escrow: Escrow): string {
  const warnings: string[] = [];

  if (escrow.releasers.includes(escrow.payer)) {
    warnings.push(
      "The payer is also a releaser. The payer can authorize a refund, so a Funded status does not guarantee payment to the payee.",
    );
  }

  if (escrow.threshold > 1) {
    warnings.push(
      `This escrow requires ${escrow.threshold} distinct releasers to approve settlement. Check that you trust at least that many; a colluding threshold can settle early.`,
    );
  }

  if (escrow.refundAfter === undefined) {
    warnings.push(
      "No timeout refund is configured. Check that the releaser arrangement is acceptable for the full fulfilment window.",
    );
  } else {
    const remainingMs = Number(escrow.refundAfter * 1000n - BigInt(Date.now()));
    if (remainingMs <= 0) {
      warnings.push(
        "The refund deadline has passed. Anyone may trigger a refund to the stored refund destination; the releaser can still release.",
      );
    } else {
      const days = Math.ceil(remainingMs / 86_400_000);
      warnings.push(
        `The refund deadline passes in ${days} ${days === 1 ? "day" : "days"}. After it passes, anyone may trigger a refund to the stored refund destination.`,
      );
    }
  }

  if (escrow.refundTo !== escrow.payer) {
    warnings.push(
      "The refund destination differs from the payer. Verify this address: a timeout refund goes to this stored destination.",
    );
  }

  if (escrow.releasers.includes(escrow.refundTo)) {
    warnings.push("The refund destination is also the first releaser. Review this role overlap before relying on the escrow.");
  }

  return warnings.length
    ? `<aside class="warnings" role="note"><strong>Payee checks — read before relying on this escrow</strong><ul>${warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join("")}</ul></aside>`
    : "";
}

function deadlineMarkup(deadline: bigint | undefined): string {
  if (deadline === undefined) return "No timeout refund configured";

  const date = new Date(Number(deadline) * 1000);
  const remainingMs = Number(deadline * 1000n - BigInt(Date.now()));
  if (remainingMs <= 0) return `Passed · ${date.toLocaleString()}`;

  const days = Math.ceil(remainingMs / 86_400_000);
  return `${days} ${days === 1 ? "day" : "days"} · ${date.toLocaleString()}`;
}

function historyMarkup(history: History): string {
  if (history.state === "unavailable") {
    return `
      <div class="history">
        <h3>Transaction history</h3>
        <p class="muted" role="alert">The transaction history couldn't be loaded. This doesn't mean the escrow has no events. Inspect it again to retry.</p>
      </div>`;
  }
  const { events, complete } = history;
  if (!events.length && complete) {
    return `
      <div class="history">
        <h3>Transaction history</h3>
        <p class="muted">No retained lifecycle events were found for this escrow.</p>
      </div>`;
  }

  return `
    <div class="history">
      <h3>Transaction history</h3>
      <ol>
        ${events.map((event) => {
          const hash = escapeHtml(event.transactionHash);
          const shortHash = escapeHtml(`${event.transactionHash.slice(0, 12)}…`);
          return `<li>
            <span>${escapeHtml(event.type)}</span>
            <small>Ledger ${event.ledger}</small>
            <a href="https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(event.transactionHash)}"
              target="_blank" rel="noopener noreferrer">${shortHash}</a>
          </li>`;
        }).join("")}
      </ol>
      ${complete ? "" : `<p class="muted">This contract is very busy, so only part of the retained history was searched.</p>`}
    </div>`;
}

function setLoading(loading: boolean): void {
  output.setAttribute("aria-busy", String(loading));
  if (loading) {
    output.innerHTML = `<section class="panel loading"><span class="spinner" aria-hidden="true"></span><p>Reading public testnet data…</p></section>`;
  }
}

function showError(message: string): void {
  output.innerHTML = `
    <section class="panel error" role="alert">
      <strong>Could not inspect this escrow</strong>
      <p>${escapeHtml(message)}</p>
      <p class="muted">Check the contract ID and escrow ID, then try again.</p>
    </section>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;",
  })[character]!);
}
