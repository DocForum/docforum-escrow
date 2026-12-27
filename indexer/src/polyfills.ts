// SubQuery's sandbox has no TextEncoder or TextDecoder globals, but the Stellar
// libraries expect them. Node's `util` is one of the built-ins it allows.
import { TextDecoder, TextEncoder } from "util";

const globals = globalThis as Record<string, unknown>;
globals.TextDecoder ??= TextDecoder;
globals.TextEncoder ??= TextEncoder;
