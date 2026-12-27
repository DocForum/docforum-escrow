import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  useEscrow,
  useEscrowActions,
  useEscrowTimeline,
  useSettlementCheck,
  type Escrow,
  type EscrowSigner,
} from "@docforum/escrow-react";
import {
  getTokenInfo,
  parseAmount,
  rpcTokenInfoSource,
  signerAddress,
} from "@docforum/escrow-sdk";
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
import {
  TOKEN_METADATA_DEBOUNCE_MS,
  canSubmitCreate,
  createTokenMetadataController,
  formatEscrowAmount,
  initialTokenMetadataState,
  validateCreateAmount,
  type AmountValidationResult,
  type TokenMetadataState,
} from "./token-metadata.js";
import { connectWallet } from "./wallet.js";

const configured = Boolean(import.meta.env.VITE_ESCROW_CONTRACT_ID);
const tokenInfoSource = rpcTokenInfoSource(
  import.meta.env.VITE_RPC_URL ? { rpcUrl: import.meta.env.VITE_RPC_URL } : {},
);

// Default to the native XLM Stellar Asset Contract on testnet; decimals and
// symbol are read from the token contract via `getTokenInfo`.
const TESTNET_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const code = { fontFamily: "ui-monospace, monospace", overflowWrap: "anywhere" } as const;
const muted = { color: "#555" } as const;
const row = { display: "grid", gridTemplateColumns: "11rem 1fr", gap: "0.25rem 1rem", margin: 0 } as const;
const cell = { margin: 0 } as const;
const errorText = { color: "#b91c1c", margin: "0.75rem 0" } as const;
const notice = {
  borderLeft: "4px solid #b45309",
  background: "#fffbeb",
  padding: "0.5rem 0.75rem",
  margin: "0.75rem 0",
} as const;

// Visually hidden but still read by screen readers (live announcements).
const srOnly = {
  position: "absolute",
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

/** Seconds left at which assistive tech is told the refund is about to open. */
const REFUND_SOON_SECONDS = 60;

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

function useTokenMetadata(rawToken: string | undefined, debounceMs: number): TokenMetadataState {
  const [state, setState] = useState<TokenMetadataState>(() => initialTokenMetadataState(rawToken ?? ""));

  useEffect(() => {
    const controller = createTokenMetadataController({
      loadTokenInfo: (address) => getTokenInfo(address, tokenInfoSource),
      onStateChange: setState,
      debounceMs,
    });
    controller.setToken(rawToken ?? "");
    return () => controller.dispose();
  }, [rawToken, debounceMs]);

  return state;
}

function renderEscrowAmount(
  amount: bigint,
  tokenState: TokenMetadataState,
  t: Translate,
  locale: Locale,
): string {
  return formatEscrowAmount(
    amount,
    tokenState,
    (value, decimals) => formatLocalAmount(value, decimals, locale),
    {
      readyWithSymbol: (formatted, symbol, raw) =>
        t("amountReadyWithSymbol", { amount: formatted, symbol, raw }),
      ready: (formatted, raw) => t("amountReady", { amount: formatted, raw }),
      loading: (raw) => t("amountLoading", { raw }),
      error: (raw, message) => t("amountError", { raw, message }),
      invalid: (raw) => t("amountInvalidToken", { raw }),
      idle: (raw) => t("amountNotLoaded", { raw }),
    },
  );
}

function renderValidationMessage(
  validation: Extract<AmountValidationResult, { status: "invalid" }>,
  t: Translate,
): string {
  if (validation.code === "empty") return t("amountRequired");
  if (validation.code === "nonPositive") return t("amountMustBePositive");
  return validation.message;
}

/**
 * Everything a payee should read before trusting a `Funded` escrow, mirroring
 * threat model T8 (releasers/threshold, refundAfter, refundTo) plus the fee
 * from ADR 0010 and the remaining `Escrow` fields.
 */
function PayeeReview({
  escrow,
  tokenState,
  viewer,
  t,
  locale,
}: {
  escrow: Escrow;
  tokenState: TokenMetadataState;
  viewer?: string;
  t: Translate;
  locale: Locale;
}) {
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
        <dd style={cell}>{renderEscrowAmount(escrow.amount, tokenState, t, locale)}</dd>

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
  // `failed` messages are rendered outside the polite live regions and
  // receive focus, so a failure is announced once, by the focus move.
  type Outcome = { render: Render; failed: boolean };
  const [walletStatus, setWalletStatusRaw] = useState<Outcome>({
    render: (tr: Translate) => tr("walletNotConnected"),
    failed: false,
  });
  const setWalletStatus = (render: Render, failed = false) => setWalletStatusRaw({ render, failed });
  const [lastAction, setLastActionRaw] = useState<Outcome>();
  const setLastAction = (render: Render | undefined, failed = false) =>
    setLastActionRaw(render === undefined ? undefined : { render, failed });
  const walletErrorRef = useRef<HTMLParagraphElement>(null);
  const actionErrorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (walletStatus.failed) walletErrorRef.current?.focus();
  }, [walletStatus]);
  useEffect(() => {
    if (lastAction?.failed) actionErrorRef.current?.focus();
  }, [lastAction]);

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

  const createTokenState = useTokenMetadata(token, TOKEN_METADATA_DEBOUNCE_MS);
  const escrowTokenState = useTokenMetadata(escrow?.token, 0);
  const amountValidation = useMemo(
    () => validateCreateAmount(amountText, createTokenState, parseAmount),
    [amountText, createTokenState],
  );
  const canCreate = canSubmitCreate({
    configured,
    hasSigner: Boolean(signer),
    tokenState: createTokenState,
    amountValidation,
  });

  // Screen readers hear only threshold changes, never the per-second count.
  const refundPhase: "none" | "pending" | "soon" | "open" = !timeline.hasDeadline
    ? "none"
    : timeline.expired
      ? "open"
      : Math.ceil((timeline.remainingMs ?? 0) / 1000) <= REFUND_SOON_SECONDS
        ? "soon"
        : "pending";
  const [refundAnnouncement, setRefundAnnouncement] = useState("");
  const phaseRef = useRef<{ key: string; phase: typeof refundPhase }>();
  useEffect(() => {
    const key = escrowId?.toString() ?? "";
    const previous = phaseRef.current;
    phaseRef.current = { key, phase: refundPhase };
    // Stay silent on first load, when switching escrows and when data first arrives.
    // A deadline appearing already-open (data just loaded) is not a transition.
    if (
      previous === undefined ||
      previous.key !== key ||
      previous.phase === refundPhase ||
      previous.phase === "none"
    ) {
      setRefundAnnouncement("");
      return;
    }
    if (refundPhase === "open") setRefundAnnouncement(t("refundNowOpen"));
    else if (refundPhase === "soon") setRefundAnnouncement(t("refundOpensSoon", { seconds: REFUND_SOON_SECONDS }));
  }, [refundPhase, escrowId, t]);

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
      setWalletStatus(() => message, true);
    }
  }

  async function act(kind: "release" | "refund" | "accept" | "cancel") {
    setLastAction(undefined);
    try {
      if (escrowId === undefined) {
        setLastAction((tr) => tr("invalidEscrowId"));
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
        setLastAction((tr) => refusal(tr, error), true);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setLastAction(() => message, true);
    }
  }

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    setLastAction(undefined);
    if (!signer) {
      setLastAction((tr) => tr("connectFirst"), true);
      return;
    }
    if (createTokenState.status !== "ready") {
      setLastAction((tr) => tr("waitTokenMetadata"), true);
      return;
    }
    if (amountValidation.status !== "valid") {
      if (amountValidation.status === "invalid") {
        const invalid = amountValidation;
        setLastAction((tr) => renderValidationMessage(invalid, tr), true);
      } else {
        setLastAction((tr) => tr("waitTokenMetadata"), true);
      }
      return;
    }
    try {
      const amount = amountValidation.baseUnits;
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
        setLastAction((tr) => refusal(tr, error), true);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setLastAction(() => message, true);
    }
  }

  function renderCreateTokenSummary(state: Extract<TokenMetadataState, { status: "ready" }>): string {
    const name = state.info.name.trim();
    const symbol = state.info.symbol.trim();
    const decimals = state.info.decimals;
    if (name && symbol && name !== symbol) {
      return t("tokenReadyNamed", { name, symbol, decimals });
    }
    const label = name || symbol;
    if (label) {
      return t("tokenReady", { label, decimals });
    }
    return t("tokenReadyNoLabel", { decimals });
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
        <div role="status">{!walletStatus.failed && <p>{walletStatus.render(t)}</p>}</div>
        {walletStatus.failed && (
          <p ref={walletErrorRef} tabIndex={-1} style={errorText}>
            {walletStatus.render(t)}
          </p>
        )}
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
            <br />
            {createTokenState.status === "idle" && (
              <small style={muted}>{t("tokenIdle")}</small>
            )}
            {createTokenState.status === "loading" && (
              <small style={muted}>{t("tokenLoading")}</small>
            )}
            {createTokenState.status === "ready" && (
              <small style={muted}>{renderCreateTokenSummary(createTokenState)}</small>
            )}
            {createTokenState.status === "invalid" && (
              <small role="alert" style={errorText}>
                {t("tokenInvalidAddress")}
              </small>
            )}
            {createTokenState.status === "error" && (
              <small role="alert" style={errorText}>
                {t("tokenLoadError", { message: createTokenState.message })}
              </small>
            )}
          </p>
          <p>
            <label>
              {createTokenState.status === "ready"
                ? createTokenState.info.symbol.trim()
                  ? t("amountLabelWithSymbol", {
                      symbol: createTokenState.info.symbol.trim(),
                      decimals: createTokenState.info.decimals,
                    })
                  : t("amountLabel", { decimals: createTokenState.info.decimals })
                : t("amountLabelPending")}{" "}
              <input value={amountText} onChange={(event) => setAmountText(event.target.value)} />
            </label>
            <br />
            {amountValidation.status === "valid" && (
              <small style={muted}>
                {t("amountBaseUnits", { raw: amountValidation.baseUnits.toString() })}
              </small>
            )}
            {amountValidation.status === "invalid" && (
              <small role="alert" style={errorText}>
                {renderValidationMessage(amountValidation, t)}
              </small>
            )}
            {amountValidation.status === "waiting" && (
              <small style={muted}>{t("amountWaitingMetadata")}</small>
            )}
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
          <button type="submit" disabled={!canCreate}>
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
          {escrowId === undefined ? t("invalidEscrowId") : ""}
        </p>
        <button disabled={escrowId === undefined || !configured} onClick={() => void refetch()}>
          {t("refresh")}
        </button>

        <div role="status">{configured && escrowId !== undefined && isPending && <p>{t("loading")}</p>}</div>
        {escrowId !== undefined && error && <p role="alert">{error.message}</p>}
        {escrowId !== undefined && escrow && (
          <>
            <p>{t("statusLine", { status: escrow.status })}</p>
            <p>{t("payeeLine", { payee: escrow.payee })}</p>
            <p>
              {t("amountLine", {
                value: renderEscrowAmount(escrow.amount, escrowTokenState, t, locale),
              })}
            </p>
            {/* Not a live region: it changes every second. Threshold changes are announced below. */}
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

            {acceptancePending && (
              <PayeeReview
                escrow={escrow}
                tokenState={escrowTokenState}
                viewer={viewer}
                t={t}
                locale={locale}
              />
            )}

            <h3>{t("actionsHeading")}</h3>
            {escrow.requiresAcceptance && escrow.status === "Funded" && escrow.acceptedAt !== undefined && (
              <p style={muted}>{t("cancelUnavailable")}</p>
            )}
            <button
              disabled={!releaseCheckResult?.ok}
              aria-describedby={
                [
                  !acceptanceSatisfied ? "release-hint" : undefined,
                  releaseCheckResult?.reason ? "release-blocked" : undefined,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              onClick={() => void act("release")}
            >
              {t("release")}
            </button>{" "}
            <button
              disabled={!refundCheckResult?.ok}
              aria-describedby={refundCheckResult?.reason ? "refund-blocked" : undefined}
              onClick={() => void act("refund")}
            >
              {t("refund")}
            </button>{" "}
            {acceptancePending && (
              <>
                <button
                  disabled={!isPayee}
                  aria-describedby={!isPayee ? "accept-hint" : undefined}
                  onClick={() => void act("accept")}
                >
                  {t("accept")}
                </button>{" "}
                <button
                  disabled={!isPayer}
                  aria-describedby={!isPayer ? "cancel-hint" : undefined}
                  onClick={() => void act("cancel")}
                >
                  {t("cancel")}
                </button>
              </>
            )}
            {acceptancePending && !isPayee && (
              <p id="accept-hint" style={muted}>
                {t("acceptOnlyPayee")}
              </p>
            )}
            {acceptancePending && !isPayer && (
              <p id="cancel-hint" style={muted}>
                {t("cancelOnlyPayer")}
              </p>
            )}
            {!acceptanceSatisfied && (
              <p id="release-hint" style={muted}>
                {t("releaseWaitsAcceptance")}
              </p>
            )}
            {releaseCheckResult?.reason && (
              <p id="release-blocked" style={muted}>
                {t("settlementBlocked", {
                  action: t("release"),
                  code: releaseCheckResult.reason,
                  explanation: explainError(t, releaseCheckResult.reason),
                })}
              </p>
            )}
            {refundCheckResult?.reason && (
              <p id="refund-blocked" style={muted}>
                {t("settlementBlocked", {
                  action: t("refund"),
                  code: refundCheckResult.reason,
                  explanation: explainError(t, refundCheckResult.reason),
                })}
              </p>
            )}
          </>
        )}
        <div role="status">
          {actions.isPending && <p>{t("waitingWallet")}</p>}
          {lastAction && !lastAction.failed && <p>{lastAction.render(t)}</p>}
        </div>
        {lastAction?.failed && (
          <p ref={actionErrorRef} tabIndex={-1} style={errorText}>
            {lastAction.render(t)}
          </p>
        )}
        <div role="status" style={srOnly}>
          {refundAnnouncement}
        </div>
      </section>
    </main>
  );
}
