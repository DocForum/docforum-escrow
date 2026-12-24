import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  useEscrow,
  useEscrowActions,
  useEscrowTimeline,
  useSettlementCheck,
  type Escrow,
  type EscrowSigner,
} from "@docforum/escrow-react";
import { parseAmount, signerAddress } from "@docforum/escrow-sdk";
import {
  LOCALES,
  LOCALE_NAMES,
  createTranslator,
  detectLocale,
  explainError,
  formatDateTime,
  formatLocalAmount,
  formatPercentFromBps,
  resolveLocale,
  type Locale,
  type Translate,
} from "./i18n/index.js";
import { connectWallet } from "./wallet.js";

const configured = Boolean(import.meta.env.VITE_ESCROW_CONTRACT_ID);

// The demo treats every amount as a 7-decimal token, which is what the native
// XLM Stellar Asset Contract uses on testnet. Change both when demoing another
// token.
const XLM_DECIMALS = 7;
const TESTNET_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const code = { fontFamily: "ui-monospace, monospace", overflowWrap: "anywhere" } as const;
const muted = { color: "#555" } as const;
const row = { display: "grid", gridTemplateColumns: "11rem 1fr", gap: "0.25rem 1rem", margin: 0 } as const;
const cell = { margin: 0 } as const;
const notice = {
  borderLeft: "4px solid #b45309",
  background: "#fffbeb",
  padding: "0.5rem 0.75rem",
  margin: "0.75rem 0",
} as const;

/** Splits a translated string around one `{name}` slot so markup can fill it. */
function withSlot(t: Translate, key: Parameters<Translate>[0], name: string, node: ReactNode) {
  const marker = "\u0001";
  const [before = "", after = ""] = t(key, { [name]: marker }).split(marker);
  return (
    <>
      {before}
      {node}
      {after}
    </>
  );
}

function Address({ value, viewer, t }: { value: string; viewer?: string; t: Translate }) {
  return (
    <code style={code}>
      {value}
      {viewer === value ? t("you") : ""}
    </code>
  );
}

/** A refused/failed call: the code stays untranslated, its explanation is localised. */
function refusal(t: Translate, error: { code: string; message: string }): string {
  return `${t("refusedBeforeSigning", { code: error.code, explanation: explainError(t, error.code) })} (${t("originalMessage", { message: error.message })})`;
}

/**
 * Everything a payee should read before trusting a `Funded` escrow, mirroring
 * threat model T8 (releasers/threshold, refundAfter, refundTo) plus the fee
 * from ADR 0010 and the remaining `Escrow` fields.
 */
function PayeeReview({ escrow, viewer, t, locale }: { escrow: Escrow; viewer?: string; t: Translate; locale: Locale }) {
  const time = (value: bigint) => formatDateTime(value, locale);
  const payerIsReleaser = escrow.releasers.includes(escrow.payer);
  const refundsElsewhere = escrow.refundTo !== escrow.payer;
  const fee =
    escrow.feeBps !== undefined
      ? t("feeValue", {
          bps: escrow.feeBps,
          percent: formatPercentFromBps(escrow.feeBps, locale),
          recipient: escrow.feeRecipient ?? "—",
        })
      : t("feeNone");

  return (
    <section aria-label={t("reviewLabel")} style={{ border: "1px solid #d1d5db", borderRadius: 6, padding: "0.75rem 1rem" }}>
      <h3 style={{ marginTop: 0 }}>{t("reviewHeading")}</h3>
      <p style={muted}>
        {withSlot(t, "reviewIntro", "funded", <code>Funded</code>)}
      </p>

      <dl style={row}>
        <dt>{t("rowStatus")}</dt>
        <dd style={cell}>{escrow.status}</dd>

        <dt>{t("rowPayer")}</dt>
        <dd style={cell}>
          <Address value={escrow.payer} viewer={viewer} t={t} />
        </dd>

        <dt>{t("rowPayee")}</dt>
        <dd style={cell}>
          <Address value={escrow.payee} viewer={viewer} t={t} />
        </dd>

        <dt>{t("rowAmount")}</dt>
        <dd style={cell}>
          {t("rowAmountValue", {
            amount: formatLocalAmount(escrow.amount, XLM_DECIMALS, locale),
            stroops: escrow.amount.toString(),
          })}
        </dd>

        <dt>{t("rowToken")}</dt>
        <dd style={cell}>
          <Address value={escrow.token} t={t} />
        </dd>

        <dt>{t("rowConditionRef")}</dt>
        <dd style={cell}>
          <code style={code}>{escrow.conditionRef || "—"}</code>
        </dd>

        <dt>{t("rowReleasersThreshold")}</dt>
        <dd style={cell}>
          {t("thresholdValue", { threshold: escrow.threshold, total: escrow.releasers.length })}
        </dd>

        <dt>{t("rowReleaserAddresses")}</dt>
        <dd style={cell}>
          <ul style={{ margin: 0, paddingLeft: "1.25rem" }}>
            {escrow.releasers.map((address) => (
              <li key={address}>
                <Address value={address} viewer={viewer} t={t} />
              </li>
            ))}
          </ul>
        </dd>

        <dt>{t("rowRefundAfter")}</dt>
        <dd style={cell}>
          {escrow.refundAfter === undefined
            ? t("noDeadline")
            : t("deadlineValue", { time: time(escrow.refundAfter), unix: escrow.refundAfter.toString() })}
        </dd>

        <dt>{t("rowRefundDestination")}</dt>
        <dd style={cell}>
          <Address value={escrow.refundTo} viewer={viewer} t={t} />
          {refundsElsewhere ? t("refundNotToPayer") : t("refundToPayer")}
        </dd>

        <dt>{t("rowReleaseNotBefore")}</dt>
        <dd style={cell}>
          {escrow.releaseNotBefore === undefined
            ? t("notTimeLocked")
            : time(escrow.releaseNotBefore)}
        </dd>

        <dt>{t("rowFee")}</dt>
        <dd style={cell}>{fee}</dd>

        <dt>{t("rowCallback")}</dt>
        <dd style={cell}>{escrow.notifyPayee ? t("callbackYes") : t("callbackNo")}</dd>

        <dt>{t("rowAcceptance")}</dt>
        <dd style={cell}>
          {escrow.requiresAcceptance ? t("acceptanceRequired") : t("acceptanceNotRequired")} ·{" "}
          {escrow.acceptedAt === undefined ? t("notAcceptedYet") : t("acceptedAt", { time: time(escrow.acceptedAt) })}
        </dd>
      </dl>

      {payerIsReleaser && (
        <p style={notice} role="note">
          {t("payerIsReleaserNote")}
        </p>
      )}
      {refundsElsewhere && (
        <p style={notice} role="note">
          {withSlot(t, "refundElsewhereNote", "address", <code style={code}>{escrow.refundTo}</code>)}
        </p>
      )}
    </section>
  );
}

export function App() {
  const [escrowIdText, setEscrowIdText] = useState("0");
  const [signer, setSigner] = useState<EscrowSigner>();
  // Status/result lines are stored as renderers so they re-translate when the
  // locale changes instead of freezing the language they were created in.
  const [locale, setLocale] = useState<Locale>(detectLocale);
  const t = useMemo(() => createTranslator(locale), [locale]);
  type Render = (t: Translate) => string;
  const [walletStatus, setWalletStatusRaw] = useState<Render>(() => (tr: Translate) => tr("walletNotConnected"));
  const setWalletStatus = (render: Render) => setWalletStatusRaw(() => render);
  const [lastAction, setLastActionRaw] = useState<Render>();
  const setLastAction = (render: Render | undefined) => setLastActionRaw(() => render);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = t("appTitle");
  }, [locale, t]);

  const [payee, setPayee] = useState("");
  const [token, setToken] = useState(TESTNET_XLM_SAC);
  const [amountText, setAmountText] = useState("1");
  const [conditionRef, setConditionRef] = useState("demo-escrow-1");
  const [releaser, setReleaser] = useState("");
  const [refundAfterText, setRefundAfterText] = useState("");
  const [refundTo, setRefundTo] = useState("");
  const [requiresAcceptance, setRequiresAcceptance] = useState(true);

  const escrowId = useMemo<bigint | undefined>(() => {
    const trimmed = escrowIdText.trim();
    if (trimmed === "") return undefined;
    try {
      const parsed = BigInt(trimmed);
      return parsed >= 0n ? parsed : undefined;
    } catch {
      return undefined;
    }
  }, [escrowIdText]);

  const viewer = signer ? signerAddress(signer) : undefined;
  const { data: escrow, isPending, error, refetch } = useEscrow(escrowId ?? 0n, {
    enabled: configured && escrowId !== undefined,
  });
  const timeline = useEscrowTimeline(escrow);
  const actions = useEscrowActions(signer);
  const releaseCheck = useSettlementCheck(escrowId ?? 0n, {
    action: "release",
    caller: viewer,
    enabled: configured && escrowId !== undefined,
  });
  const refundCheck = useSettlementCheck(escrowId ?? 0n, {
    action: "refund",
    caller: viewer,
    enabled: configured && escrowId !== undefined,
  });
  const releaseCheckResult = releaseCheck.data;
  const refundCheckResult = refundCheck.data;

  // Both actions exist only while the escrow is Funded, configured for
  // acceptance, and not yet accepted — exactly the window the contract allows.
  const acceptancePending =
    escrow !== undefined &&
    escrow.status === "Funded" &&
    escrow.requiresAcceptance &&
    escrow.acceptedAt === undefined;
  const isPayee = viewer !== undefined && viewer === escrow?.payee;
  const isPayer = viewer !== undefined && viewer === escrow?.payer;
  const acceptanceSatisfied = escrow !== undefined && (!escrow.requiresAcceptance || escrow.acceptedAt !== undefined);

  async function onConnect() {
    try {
      const connected = await connectWallet();
      setSigner(connected);
      setWalletStatus((tr) => tr("walletConnectedAs", { address: connected.address }));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setWalletStatus(() => message);
    }
  }

  async function act(kind: "release" | "refund" | "accept" | "cancel") {
    setLastAction(undefined);
    try {
      if (escrowId === undefined) {
        setLastAction(() => "Enter a valid, non-negative escrow id first.");
        return;
      }
      const result =
        kind === "release"
          ? await actions.release(escrowId)
          : kind === "refund"
            ? await actions.refund(escrowId)
            : kind === "accept"
              ? await actions.accept(escrowId)
              : await actions.cancel(escrowId);
      if (result.status === "success") {
        const { txHash } = result.data;
        setLastAction((tr) => tr("sent", { txHash }));
      } else if (result.status === "rejected") {
        setLastAction((tr) => tr("rejectedInWallet"));
      } else {
        const { error } = result;
        setLastAction((tr) => refusal(tr, error));
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setLastAction(() => message);
    }
  }

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    setLastAction(undefined);
    if (!signer) {
      setLastAction((tr) => tr("connectFirst"));
      return;
    }
    try {
      const amount = parseAmount(amountText, XLM_DECIMALS);
      const refundAfter =
        refundAfterText === ""
          ? undefined
          : BigInt(Math.floor(new Date(refundAfterText).getTime() / 1_000));
      const result = await actions.createEscrow({
        payee: payee.trim(),
        token: token.trim(),
        amount,
        conditionRef: conditionRef.trim(),
        // Leaving the releaser blank uses the connected wallet. The demo
        // default keeps payer == releaser, which is exactly the T8 case the
        // review panel warns about.
        releaser: releaser.trim() === "" ? signerAddress(signer) : releaser.trim(),
        requiresAcceptance,
        ...(refundAfter === undefined ? {} : { refundAfter }),
        ...(refundTo.trim() === "" ? {} : { refundTo: refundTo.trim() }),
      });
      if (result.status === "success") {
        const id = result.data.escrowId.toString();
        const { txHash } = result.data;
        setEscrowIdText(id);
        setLastAction((tr) => tr("createdEscrow", { id, txHash }));
      } else if (result.status === "rejected") {
        setLastAction((tr) => tr("rejectedInWallet"));
      } else {
        const { error } = result;
        setLastAction((tr) => refusal(tr, error));
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setLastAction(() => message);
    }
  }

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 760, margin: "2rem auto", lineHeight: 1.5 }}>
      <p style={{ textAlign: "right", margin: 0 }}>
        <label>
          {t("language")}{" "}
          <select value={locale} onChange={(event) => setLocale(resolveLocale(event.target.value))}>
            {LOCALES.map((code) => (
              <option key={code} value={code} lang={code}>
                {LOCALE_NAMES[code]}
              </option>
            ))}
          </select>
        </label>
      </p>
      <h1>{t("appTitle")}</h1>
      <p>
        {t("testnetOnly")} {configured ? t("configuredIntro") : t("unconfiguredIntro")}
      </p>

      <section>
        <h2>{t("walletHeading")}</h2>
        <button onClick={onConnect}>{t("connectWallet")}</button>
        <p>{walletStatus(t)}</p>
      </section>

      <section>
        <h2>{t("createHeading")}</h2>
        <form onSubmit={(event) => void onCreate(event)}>
          <p>
            <label>
              {t("payeeAddress")} <input size={58} value={payee} onChange={(event) => setPayee(event.target.value)} />
            </label>
          </p>
          <p>
            <label>
              {t("releaserAddress")}{" "}
              <input
                size={58}
                placeholder={t("releaserPlaceholder")}
                value={releaser}
                onChange={(event) => setReleaser(event.target.value)}
              />
            </label>
          </p>
          <p>
            <label>
              {t("tokenContract")} <input size={58} value={token} onChange={(event) => setToken(event.target.value)} />
            </label>
          </p>
          <p>
            <label>
              {t("amountLabel", { decimals: XLM_DECIMALS })}{" "}
              <input value={amountText} onChange={(event) => setAmountText(event.target.value)} />
            </label>
          </p>
          <p>
            <label>
              {t("conditionRef")}{" "}
              <input
                size={40}
                value={conditionRef}
                onChange={(event) => setConditionRef(event.target.value)}
              />
            </label>
            <br />
            <small style={muted}>
              {t("conditionRefWarning")}
            </small>
          </p>
          <p>
            <label>
              {t("refundDeadlineOptional")}{" "}
              <input
                type="datetime-local"
                value={refundAfterText}
                onChange={(event) => setRefundAfterText(event.target.value)}
              />
            </label>
          </p>
          <p>
            <label>
              {t("refundDestinationOptional")}{" "}
              <input
                size={58}
                placeholder={t("refundToPlaceholder")}
                value={refundTo}
                onChange={(event) => setRefundTo(event.target.value)}
              />
            </label>
          </p>
          <p>
            <label>
              <input
                type="checkbox"
                checked={requiresAcceptance}
                onChange={(event) => setRequiresAcceptance(event.target.checked)}
              />{" "}
              {t("requireAcceptance")}
            </label>
            <br />
            <small style={muted}>
              {t("acceptanceFeeNote")}
            </small>
          </p>
          <button type="submit" disabled={!configured || !signer}>
            {t("createButton")}
          </button>
        </form>
      </section>

      <section>
        <h2>{t("escrowHeading")}</h2>
        <label>
          {t("escrowId")}{" "}
          <input
            inputMode="numeric"
            value={escrowIdText}
            onChange={(event) => setEscrowIdText(event.target.value)}
            aria-invalid={escrowId === undefined}
            aria-describedby="escrow-id-validation"
          />
        </label>
        <p id="escrow-id-validation" role={escrowId === undefined ? "alert" : undefined}>
          {escrowId === undefined ? "Enter a valid non-negative integer escrow id." : ""}
        </p>
        <button disabled={escrowId === undefined || !configured} onClick={() => void refetch()}>
          {t("refresh")}
        </button>

        {configured && escrowId !== undefined && isPending && <p>{t("loading")}</p>}
        {escrowId !== undefined && error && <p role="alert">{error.message}</p>}
        {escrowId !== undefined && escrow && (
          <>
            <p>{t("statusLine", { status: escrow.status })}</p>
            <p>{t("payeeLine", { payee: escrow.payee })}</p>
            <p>
              {t("amountLine", {
                amount: formatLocalAmount(escrow.amount, XLM_DECIMALS, locale),
                stroops: escrow.amount.toString(),
              })}
            </p>
            <p>
              {t("refundDeadlineLabel")}{" "}
              {timeline.hasDeadline
                ? timeline.expired
                  ? t("deadlinePassed")
                  : t("deadlineRemaining", {
                      seconds: new Intl.NumberFormat(locale).format(Math.ceil((timeline.remainingMs ?? 0) / 1000)),
                    })
                : t("deadlineNone")}
            </p>
            {escrow.acceptedAt !== undefined && (
              <p>{t("payeeAcceptedAt", { time: formatDateTime(escrow.acceptedAt, locale) })}</p>
            )}

            {acceptancePending && <PayeeReview escrow={escrow} viewer={viewer} t={t} locale={locale} />}

            <h3>{t("actionsHeading")}</h3>
            {escrow.requiresAcceptance && escrow.status === "Funded" && escrow.acceptedAt !== undefined && (
              <p style={muted}>{t("cancelUnavailable")}</p>
            )}
            <button disabled={!releaseCheckResult?.ok} onClick={() => void act("release")}>
              {t("release")}
            </button>{" "}
            <button disabled={!refundCheckResult?.ok} onClick={() => void act("refund")}>
              {t("refund")}
            </button>{" "}
            {acceptancePending && (
              <>
                <button disabled={!isPayee} onClick={() => void act("accept")}>
                  {t("accept")}
                </button>{" "}
                <button disabled={!isPayer} onClick={() => void act("cancel")}>
                  {t("cancel")}
                </button>
              </>
            )}
            {acceptancePending && !isPayee && <p style={muted}>{t("acceptOnlyPayee")}</p>}
            {acceptancePending && !isPayer && <p style={muted}>{t("cancelOnlyPayer")}</p>}
            {!acceptanceSatisfied && <p style={muted}>{t("releaseWaitsAcceptance")}</p>}
            {releaseCheckResult?.reason && (
              <p style={muted}>
                {t("settlementBlocked", {
                  action: t("release"),
                  code: releaseCheckResult.reason,
                  explanation: explainError(t, releaseCheckResult.reason),
                })}
              </p>
            )}
            {refundCheckResult?.reason && (
              <p style={muted}>
                {t("settlementBlocked", {
                  action: t("refund"),
                  code: refundCheckResult.reason,
                  explanation: explainError(t, refundCheckResult.reason),
                })}
              </p>
            )}
            {actions.isPending && <p>{t("waitingWallet")}</p>}
            {lastAction && <p>{lastAction(t)}</p>}
          </>
        )}
      </section>
    </main>
  );
}
