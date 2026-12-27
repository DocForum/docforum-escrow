package escrow

import (
	"fmt"
	"math/big"
	"strings"

	"github.com/stellar/go-stellar-sdk/strkey"
	"github.com/stellar/go-stellar-sdk/xdr"
)

var (
	minI128 = new(big.Int).Neg(new(big.Int).Lsh(big.NewInt(1), 127))
	maxI128 = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 127), big.NewInt(1))
	two128  = new(big.Int).Lsh(big.NewInt(1), 128)
	mask64  = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 64), big.NewInt(1))
)

// bigIntToI128 encodes a signed integer into Soroban's Int128Parts (hi is the
// signed high 64 bits, lo the unsigned low 64 bits; negative values use two's
// complement across the full 128 bits).
func bigIntToI128(v *big.Int) (xdr.Int128Parts, error) {
	if v == nil {
		return xdr.Int128Parts{}, fmt.Errorf("%w: amount is nil", ErrInvalidArgument)
	}
	if v.Cmp(minI128) < 0 || v.Cmp(maxI128) > 0 {
		return xdr.Int128Parts{}, fmt.Errorf("%w: amount %s is outside the i128 range", ErrInvalidArgument, v)
	}

	unsigned := new(big.Int).Set(v)
	if v.Sign() < 0 {
		unsigned.Add(unsigned, two128)
	}

	hi := new(big.Int).Rsh(unsigned, 64)
	lo := new(big.Int).And(unsigned, mask64)
	return xdr.Int128Parts{
		Hi: xdr.Int64(int64(hi.Uint64())),
		Lo: xdr.Uint64(lo.Uint64()),
	}, nil
}

// i128ToBigInt decodes Soroban Int128Parts into a signed big.Int.
func i128ToBigInt(parts xdr.Int128Parts) *big.Int {
	hi := new(big.Int).SetInt64(int64(parts.Hi))
	hi.Lsh(hi, 64)
	lo := new(big.Int).SetUint64(uint64(parts.Lo))
	return hi.Add(hi, lo)
}

func scvBool(v bool) xdr.ScVal {
	val, _ := xdr.NewScVal(xdr.ScValTypeScvBool, v)
	return val
}

func scvU32(v uint32) xdr.ScVal {
	val, _ := xdr.NewScVal(xdr.ScValTypeScvU32, xdr.Uint32(v))
	return val
}

func scvU64(v uint64) xdr.ScVal {
	val, _ := xdr.NewScVal(xdr.ScValTypeScvU64, xdr.Uint64(v))
	return val
}

func scvI128(v *big.Int) (xdr.ScVal, error) {
	parts, err := bigIntToI128(v)
	if err != nil {
		return xdr.ScVal{}, err
	}
	return xdr.NewScVal(xdr.ScValTypeScvI128, parts)
}

func scvString(s string) xdr.ScVal {
	val, _ := xdr.NewScVal(xdr.ScValTypeScvString, xdr.ScString(s))
	return val
}

func scvSymbol(s string) xdr.ScVal {
	val, _ := xdr.NewScVal(xdr.ScValTypeScvSymbol, xdr.ScSymbol(s))
	return val
}

// scvEnumVariant encodes one variant of a unit-only contract enum the way
// Soroban represents it: a one-element vec holding the variant name, e.g.
// ScvVec([ScvSymbol("Funded")]), never a bare integer.
func scvEnumVariant(name string) xdr.ScVal {
	return scvVec([]xdr.ScVal{scvSymbol(name)})
}

// scvStatus encodes an EscrowStatus as a contract enum variant.
func scvStatus(s EscrowStatus) xdr.ScVal {
	return scvEnumVariant(s.String())
}

// scvSettleAction encodes one SettleAction for settle_many's ops vec.
func scvSettleAction(action SettleAction) (xdr.ScVal, error) {
	if !action.IsValid() {
		return xdr.ScVal{}, fmt.Errorf("%w: unknown settle action %d", ErrInvalidArgument, uint32(action))
	}
	return scvEnumVariant(action.String()), nil
}

// scvContractError encodes a contract error code as the ScVal error the
// contract itself returns for an `Err` variant (`SCV_ERROR` with error type
// `SCE_CONTRACT`). It is only needed by tests: the client never sends a
// contract error.
func scvContractError(code uint32) (xdr.ScVal, error) {
	contractCode := xdr.Uint32(code)
	return xdr.NewScVal(xdr.ScValTypeScvError, xdr.ScError{
		Type:         xdr.ScErrorTypeSceContract,
		ContractCode: &contractCode,
	})
}

func scvBytes(b []byte) xdr.ScVal {
	val, _ := xdr.NewScVal(xdr.ScValTypeScvBytes, xdr.ScBytes(b))
	return val
}

func scvVoid() xdr.ScVal {
	val, _ := xdr.NewScVal(xdr.ScValTypeScvVoid, nil)
	return val
}

func scvVec(values []xdr.ScVal) xdr.ScVal {
	vec := xdr.ScVec(values)
	val, _ := xdr.NewScVal(xdr.ScValTypeScvVec, &vec)
	return val
}

func scvMap(entries []xdr.ScMapEntry) xdr.ScVal {
	m := xdr.ScMap(entries)
	val, _ := xdr.NewScVal(xdr.ScValTypeScvMap, &m)
	return val
}

func scvOptionU64(v *uint64) xdr.ScVal {
	if v == nil {
		return scvVoid()
	}
	return scvU64(*v)
}

//lint:ignore U1000 string counterpart of scvOptionU64/scvOptionAddress, kept so the Option<String> encoders stay complete
func scvOptionString(v *string) xdr.ScVal {
	if v == nil {
		return scvVoid()
	}
	return scvString(*v)
}

func scvOptionAddress(v *string) (xdr.ScVal, error) {
	if v == nil {
		return scvVoid(), nil
	}
	return scvAddress(*v)
}

func scvOptionBytes(v []byte) xdr.ScVal {
	if v == nil {
		return scvVoid()
	}
	return scvBytes(v)
}

// parseScAddress converts a G... account address or C... contract address into
// an ScAddress.
func parseScAddress(address string) (xdr.ScAddress, error) {
	switch {
	case strings.HasPrefix(address, "G"):
		accountID, err := xdr.AddressToAccountId(address)
		if err != nil {
			return xdr.ScAddress{}, fmt.Errorf("%w: invalid account address %q: %v", ErrInvalidArgument, address, err)
		}
		return xdr.ScAddress{
			Type:      xdr.ScAddressTypeScAddressTypeAccount,
			AccountId: &accountID,
		}, nil
	case strings.HasPrefix(address, "C"):
		raw, err := strkey.Decode(strkey.VersionByteContract, address)
		if err != nil {
			return xdr.ScAddress{}, fmt.Errorf("%w: invalid contract address %q: %v", ErrInvalidArgument, address, err)
		}
		var contractID xdr.ContractId
		copy(contractID[:], raw)
		return xdr.ScAddress{
			Type:       xdr.ScAddressTypeScAddressTypeContract,
			ContractId: &contractID,
		}, nil
	default:
		return xdr.ScAddress{}, fmt.Errorf("%w: address %q must start with G or C", ErrInvalidArgument, address)
	}
}

func scvAddress(address string) (xdr.ScVal, error) {
	scAddress, err := parseScAddress(address)
	if err != nil {
		return xdr.ScVal{}, err
	}
	return xdr.NewScVal(xdr.ScValTypeScvAddress, scAddress)
}

func scAddressString(address xdr.ScAddress) (string, error) {
	s, err := address.String()
	if err != nil {
		return "", fmt.Errorf("escrow: decode address: %w", err)
	}
	return s, nil
}

func decodeAddress(v xdr.ScVal) (string, error) {
	if v.Type != xdr.ScValTypeScvAddress || v.Address == nil {
		return "", fmt.Errorf("escrow: expected address ScVal, got %s", v.Type)
	}
	return scAddressString(*v.Address)
}

func decodeU32(v xdr.ScVal) (uint32, error) {
	if v.Type != xdr.ScValTypeScvU32 || v.U32 == nil {
		return 0, fmt.Errorf("escrow: expected u32 ScVal, got %s", v.Type)
	}
	return uint32(*v.U32), nil
}

func decodeU64(v xdr.ScVal) (uint64, error) {
	if v.Type != xdr.ScValTypeScvU64 || v.U64 == nil {
		return 0, fmt.Errorf("escrow: expected u64 ScVal, got %s", v.Type)
	}
	return uint64(*v.U64), nil
}

func decodeOptionU64(v xdr.ScVal) (*uint64, error) {
	if v.Type == xdr.ScValTypeScvVoid {
		return nil, nil
	}
	decoded, err := decodeU64(v)
	if err != nil {
		return nil, err
	}
	return &decoded, nil
}

//lint:ignore U1000 string counterpart of decodeOptionU64/decodeOptionAddress, kept so the Option<String> decoders stay complete
func decodeOptionString(v xdr.ScVal) (*string, error) {
	if v.Type == xdr.ScValTypeScvVoid {
		return nil, nil
	}
	decoded, err := decodeString(v)
	if err != nil {
		return nil, err
	}
	return &decoded, nil
}

// decodeOptionAddress decodes an Optional<Address> field. The contract stores
// address-backed options as ScvVoid when absent and ScvAddress otherwise.
func decodeOptionAddress(v xdr.ScVal) (*string, error) {
	if v.Type == xdr.ScValTypeScvVoid {
		return nil, nil
	}
	decoded, err := decodeAddress(v)
	if err != nil {
		return nil, err
	}
	return &decoded, nil
}

// decodeOptionBytes32 decodes an Option<BytesN<32>> field (such as attester).
// ScvVoid decodes to nil; ScvBytes must be exactly 32 bytes.
func decodeOptionBytes32(v xdr.ScVal) ([]byte, error) {
	if v.Type == xdr.ScValTypeScvVoid {
		return nil, nil
	}
	if v.Type != xdr.ScValTypeScvBytes || v.Bytes == nil {
		return nil, fmt.Errorf("escrow: expected bytes ScVal, got %s", v.Type)
	}
	if len(*v.Bytes) != 32 {
		return nil, fmt.Errorf("escrow: expected 32-byte value, got %d bytes", len(*v.Bytes))
	}
	out := make([]byte, 32)
	copy(out, *v.Bytes)
	return out, nil
}

// decodePayeeShare decodes one contracttype PayeeShare struct by field name.
func decodePayeeShare(v xdr.ScVal) (PayeeShare, error) {
	fields, err := decodeMap(v)
	if err != nil {
		return PayeeShare{}, err
	}
	payeeVal, ok := fields["payee"]
	if !ok {
		return PayeeShare{}, fmt.Errorf("escrow: PayeeShare missing field %q", "payee")
	}
	payee, err := decodeAddress(payeeVal)
	if err != nil {
		return PayeeShare{}, err
	}
	bpsVal, ok := fields["basis_points"]
	if !ok {
		return PayeeShare{}, fmt.Errorf("escrow: PayeeShare missing field %q", "basis_points")
	}
	bps, err := decodeU32(bpsVal)
	if err != nil {
		return PayeeShare{}, err
	}
	return PayeeShare{Payee: payee, BasisPoints: bps}, nil
}

// decodePayeeShares decodes a Vec<PayeeShare>.
func decodePayeeShares(v xdr.ScVal) ([]PayeeShare, error) {
	values, err := decodeVec(v)
	if err != nil {
		return nil, err
	}
	shares := make([]PayeeShare, 0, len(values))
	for i, value := range values {
		share, err := decodePayeeShare(value)
		if err != nil {
			return nil, fmt.Errorf("escrow: payees[%d]: %w", i, err)
		}
		shares = append(shares, share)
	}
	return shares, nil
}

func decodeString(v xdr.ScVal) (string, error) {
	if v.Type != xdr.ScValTypeScvString || v.Str == nil {
		return "", fmt.Errorf("escrow: expected string ScVal, got %s", v.Type)
	}
	return string(*v.Str), nil
}

func decodeBool(v xdr.ScVal) (bool, error) {
	if v.Type != xdr.ScValTypeScvBool || v.B == nil {
		return false, fmt.Errorf("escrow: expected bool ScVal, got %s", v.Type)
	}
	return *v.B, nil
}

func decodeI128(v xdr.ScVal) (*big.Int, error) {
	if v.Type != xdr.ScValTypeScvI128 || v.I128 == nil {
		return nil, fmt.Errorf("escrow: expected i128 ScVal, got %s", v.Type)
	}
	return i128ToBigInt(*v.I128), nil
}

func decodeVec(v xdr.ScVal) ([]xdr.ScVal, error) {
	if v.Type != xdr.ScValTypeScvVec || v.Vec == nil {
		return nil, fmt.Errorf("escrow: expected vec ScVal, got %s", v.Type)
	}
	if *v.Vec == nil {
		return nil, nil
	}
	return []xdr.ScVal(**v.Vec), nil
}

// scvU64Vec encodes a Vec<u64>, as passed to get_escrows.
func scvU64Vec(ids []uint64) xdr.ScVal {
	values := make([]xdr.ScVal, len(ids))
	for i, id := range ids {
		values[i] = scvU64(id)
	}
	return scvVec(values)
}

// decodeU64Vec decodes a Vec<u64>, as returned by create_escrows.
func decodeU64Vec(v xdr.ScVal) ([]uint64, error) {
	values, err := decodeVec(v)
	if err != nil {
		return nil, err
	}
	ids := make([]uint64, 0, len(values))
	for i, value := range values {
		id, err := decodeU64(value)
		if err != nil {
			return nil, fmt.Errorf("escrow: create_escrows result %d: %w", i, err)
		}
		ids = append(ids, id)
	}
	return ids, nil
}

// decodeOptionEscrow decodes an Option<EscrowData> entry from get_escrows:
// ScvVoid is None (unknown or reclaimed id) and an ScVal map is Some.
func decodeOptionEscrow(v xdr.ScVal) (*Escrow, error) {
	if v.Type == xdr.ScValTypeScvVoid {
		return nil, nil
	}
	escrow, err := decodeEscrow(v)
	if err != nil {
		return nil, err
	}
	return &escrow, nil
}

// decodeOptionEscrowVec decodes get_escrows's Vec<Option<EscrowData>>.
func decodeOptionEscrowVec(v xdr.ScVal) ([]*Escrow, error) {
	values, err := decodeVec(v)
	if err != nil {
		return nil, err
	}
	records := make([]*Escrow, len(values))
	for i, value := range values {
		record, err := decodeOptionEscrow(value)
		if err != nil {
			return nil, fmt.Errorf("escrow: get_escrows result %d: %w", i, err)
		}
		records[i] = record
	}
	return records, nil
}

// decodeSettleResults decodes settle_many's Vec<Result<(), Error>>. Soroban
// encodes a Result as its Ok value or as the error value itself, so each
// element is ScvVoid for Ok(()) (that op settled its escrow) or an
// SCV_ERROR carrying the contract's code for Err (that op was rejected and
// its escrow was left untouched). A nil entry means success.
func decodeSettleResults(v xdr.ScVal) ([]error, error) {
	values, err := decodeVec(v)
	if err != nil {
		return nil, err
	}
	results := make([]error, len(values))
	for i, value := range values {
		switch value.Type {
		case xdr.ScValTypeScvVoid:
			// Ok(()): this op settled its escrow.
		case xdr.ScValTypeScvError:
			code, ok := contractCodeFromScVal(value)
			if !ok {
				return nil, fmt.Errorf("escrow: settle_many result %d is not a contract error", i)
			}
			results[i] = NewContractError(code)
		default:
			return nil, fmt.Errorf("escrow: settle_many result %d has unexpected ScVal type %s", i, value.Type)
		}
	}
	return results, nil
}

// decodePooledData decodes the contracttype PooledData struct.
func decodePooledData(v xdr.ScVal) (PooledData, error) {
	fields, err := decodeMap(v)
	if err != nil {
		return PooledData{}, err
	}
	target, ok := fields["funding_target"]
	if !ok {
		return PooledData{}, fmt.Errorf("escrow: PooledData missing field %q", "funding_target")
	}
	fundingTarget, err := decodeI128(target)
	if err != nil {
		return PooledData{}, err
	}
	deadline, ok := fields["funding_deadline"]
	if !ok {
		return PooledData{}, fmt.Errorf("escrow: PooledData missing field %q", "funding_deadline")
	}
	fundingDeadline, err := decodeU64(deadline)
	if err != nil {
		return PooledData{}, err
	}
	result := PooledData{FundingTarget: fundingTarget, FundingDeadline: fundingDeadline}
	// release_deadline was added by issue #288. A deployment that predates it
	// returns no such field, which decodes as "no release deadline".
	if field, ok := fields["release_deadline"]; ok {
		if result.ReleaseDeadline, err = decodeOptionU64(field); err != nil {
			return PooledData{}, err
		}
	}
	return result, nil
}

// decodeContribution decodes the contracttype Contribution struct.
func decodeContribution(v xdr.ScVal) (Contribution, error) {
	fields, err := decodeMap(v)
	if err != nil {
		return Contribution{}, err
	}
	amount, ok := fields["amount"]
	if !ok {
		return Contribution{}, fmt.Errorf("escrow: Contribution missing field %q", "amount")
	}
	contributed, err := decodeI128(amount)
	if err != nil {
		return Contribution{}, err
	}
	refunded, ok := fields["refunded"]
	if !ok {
		return Contribution{}, fmt.Errorf("escrow: Contribution missing field %q", "refunded")
	}
	isRefunded, err := decodeBool(refunded)
	if err != nil {
		return Contribution{}, err
	}
	return Contribution{Amount: contributed, Refunded: isRefunded}, nil
}

// decodeOptionContribution decodes get_contribution's Option<Contribution>:
// ScvVoid is None (the address never contributed) and an ScVal map is Some.
func decodeOptionContribution(v xdr.ScVal) (*Contribution, error) {
	if v.Type == xdr.ScValTypeScvVoid {
		return nil, nil
	}
	contribution, err := decodeContribution(v)
	if err != nil {
		return nil, err
	}
	return &contribution, nil
}

func decodeMap(v xdr.ScVal) (map[string]xdr.ScVal, error) {
	if v.Type != xdr.ScValTypeScvMap || v.Map == nil {
		return nil, fmt.Errorf("escrow: expected map ScVal, got %s", v.Type)
	}
	fields := make(map[string]xdr.ScVal)
	if *v.Map == nil {
		return fields, nil
	}
	for _, entry := range **v.Map {
		if entry.Key.Type != xdr.ScValTypeScvSymbol || entry.Key.Sym == nil {
			return nil, fmt.Errorf("escrow: expected symbol map key, got %s", entry.Key.Type)
		}
		fields[string(*entry.Key.Sym)] = entry.Val
	}
	return fields, nil
}

// decodeStatus decodes the contract's EscrowStatus enum. Soroban encodes a
// unit enum variant as a one-element vec holding the variant name, e.g.
// ScvVec([ScvSymbol("Funded")]), not as a bare integer.
func decodeStatus(v xdr.ScVal) (EscrowStatus, error) {
	if v.Type != xdr.ScValTypeScvVec || v.Vec == nil || *v.Vec == nil {
		return 0, fmt.Errorf("escrow: expected EscrowStatus enum ScVal, got %s", v.Type)
	}
	variants := **v.Vec
	if len(variants) != 1 || variants[0].Type != xdr.ScValTypeScvSymbol || variants[0].Sym == nil {
		return 0, fmt.Errorf("escrow: malformed EscrowStatus enum ScVal")
	}
	switch name := string(*variants[0].Sym); name {
	case "Funded":
		return EscrowStatusFunded, nil
	case "Released":
		return EscrowStatusReleased, nil
	case "Refunded":
		return EscrowStatusRefunded, nil
	case "Cancelled":
		return EscrowStatusCancelled, nil
	default:
		return 0, fmt.Errorf("escrow: unknown EscrowStatus variant %q", name)
	}
}

// decodeEscrow decodes the contracttype EscrowData struct from an ScVal map.
func decodeEscrow(v xdr.ScVal) (Escrow, error) {
	fields, err := decodeMap(v)
	if err != nil {
		return Escrow{}, err
	}

	required := func(name string) (xdr.ScVal, error) {
		field, ok := fields[name]
		if !ok {
			return xdr.ScVal{}, fmt.Errorf("escrow: EscrowData missing field %q", name)
		}
		return field, nil
	}

	var result Escrow
	decodeField := func(name string, target any) error {
		field, err := required(name)
		if err != nil {
			return err
		}
		switch t := target.(type) {
		case *string:
			*t, err = decodeString(field)
		case *EscrowStatus:
			*t, err = decodeStatus(field)
		case **big.Int:
			*t, err = decodeI128(field)
		case *bool:
			*t, err = decodeBool(field)
		case *uint32:
			*t, err = decodeU32(field)
		case **uint64:
			*t, err = decodeOptionU64(field)
		default:
			return fmt.Errorf("escrow: internal decode target %T unsupported", target)
		}
		return err
	}

	payer, err := required("payer")
	if err != nil {
		return Escrow{}, err
	}
	if result.Payer, err = decodeAddress(payer); err != nil {
		return Escrow{}, err
	}
	payee, err := required("payee")
	if err != nil {
		return Escrow{}, err
	}
	if result.Payee, err = decodeAddress(payee); err != nil {
		return Escrow{}, err
	}
	token, err := required("token")
	if err != nil {
		return Escrow{}, err
	}
	if result.Token, err = decodeAddress(token); err != nil {
		return Escrow{}, err
	}
	if err := decodeField("amount", &result.Amount); err != nil {
		return Escrow{}, err
	}
	if err := decodeField("condition_ref", &result.ConditionRef); err != nil {
		return Escrow{}, err
	}
	if err := decodeField("status", &result.Status); err != nil {
		return Escrow{}, err
	}
	if err := decodeField("threshold", &result.Threshold); err != nil {
		return Escrow{}, err
	}
	if err := decodeField("refund_after", &result.RefundAfter); err != nil {
		return Escrow{}, err
	}
	// refund_to was added after the original EscrowData layout. The contract
	// stores it as an Address, so decode it as an address-backed option.
	if field, ok := fields["refund_to"]; ok {
		decoded, err := decodeOptionAddress(field)
		if err != nil {
			return Escrow{}, err
		}
		result.RefundTo = decoded
	}
	// release_not_before was added after the original EscrowData layout. Decode when present.
	if field, ok := fields["release_not_before"]; ok {
		decoded, err := decodeOptionU64(field)
		if err != nil {
			return Escrow{}, err
		}
		result.ReleaseNotBefore = decoded
	}
	if err := decodeField("notify_payee", &result.NotifyPayee); err != nil {
		return Escrow{}, err
	}

	releasersVal, err := required("releasers")
	if err != nil {
		return Escrow{}, err
	}
	releaserVals, err := decodeVec(releasersVal)
	if err != nil {
		return Escrow{}, err
	}
	result.Releasers = make([]string, 0, len(releaserVals))
	for _, rv := range releaserVals {
		releaser, err := decodeAddress(rv)
		if err != nil {
			return Escrow{}, err
		}
		result.Releasers = append(result.Releasers, releaser)
	}

	// These two fields were added after the original EscrowData layout. Decode
	// them when present so the client also understands current deployments.
	if field, ok := fields["requires_acceptance"]; ok {
		decoded, err := decodeBool(field)
		if err != nil {
			return Escrow{}, err
		}
		result.RequiresAcceptance = decoded
	}
	if field, ok := fields["accepted_at"]; ok {
		decoded, err := decodeOptionU64(field)
		if err != nil {
			return Escrow{}, err
		}
		result.AcceptedAt = decoded
	}
	if field, ok := fields["payees"]; ok {
		decoded, err := decodePayeeShares(field)
		if err != nil {
			return Escrow{}, err
		}
		result.Payees = decoded
	}
	if field, ok := fields["attester"]; ok {
		decoded, err := decodeOptionBytes32(field)
		if err != nil {
			return Escrow{}, err
		}
		result.Attester = decoded
	}

	return result, nil
}

// createItemScVal encodes one CreateItem the way create_escrows takes it:
// a contracttype struct as a symbol-keyed map with refund_after as an option.
// Soroban rejects an ScMap whose keys are not in ascending key order ("ScMap
// was not sorted by key for conversion to host object"), so the entries are
// written in symbol sort order rather than struct field order.
func createItemScVal(item CreateItem) (xdr.ScVal, error) {
	payee, err := scvAddress(item.Payee)
	if err != nil {
		return xdr.ScVal{}, err
	}
	token, err := scvAddress(item.Token)
	if err != nil {
		return xdr.ScVal{}, err
	}
	amount, err := scvI128(item.Amount)
	if err != nil {
		return xdr.ScVal{}, err
	}
	releaser, err := scvAddress(item.Releaser)
	if err != nil {
		return xdr.ScVal{}, err
	}
	return scvMap([]xdr.ScMapEntry{
		{Key: scvSymbol("amount"), Val: amount},
		{Key: scvSymbol("condition_ref"), Val: scvString(item.ConditionRef)},
		{Key: scvSymbol("payee"), Val: payee},
		{Key: scvSymbol("refund_after"), Val: scvOptionU64(item.RefundAfter)},
		{Key: scvSymbol("releaser"), Val: releaser},
		{Key: scvSymbol("token"), Val: token},
	}), nil
}

// settleOpScVal encodes one (escrow_id, SettleAction) tuple for settle_many.
// Soroban represents a tuple as a vec of its elements.
func settleOpScVal(op SettleOp) (xdr.ScVal, error) {
	action, err := scvSettleAction(op.Action)
	if err != nil {
		return xdr.ScVal{}, err
	}
	return scvVec([]xdr.ScVal{scvU64(op.EscrowID), action}), nil
}

// escrowDataScVal is the inverse of decodeEscrow. It is used by unit tests today
// and keeps the field names/order in one place if the contract gains a client
// helper later.
func escrowDataScVal(e Escrow) (xdr.ScVal, error) {
	amount, err := scvI128(e.Amount)
	if err != nil {
		return xdr.ScVal{}, err
	}
	releasers := make([]xdr.ScVal, 0, len(e.Releasers))
	for _, releaser := range e.Releasers {
		value, err := scvAddress(releaser)
		if err != nil {
			return xdr.ScVal{}, err
		}
		releasers = append(releasers, value)
	}
	payer, err := scvAddress(e.Payer)
	if err != nil {
		return xdr.ScVal{}, err
	}
	payee, err := scvAddress(e.Payee)
	if err != nil {
		return xdr.ScVal{}, err
	}
	token, err := scvAddress(e.Token)
	if err != nil {
		return xdr.ScVal{}, err
	}
	refundTo, err := scvOptionAddress(e.RefundTo)
	if err != nil {
		return xdr.ScVal{}, err
	}
	entries := []xdr.ScMapEntry{
		{Key: scvSymbol("payer"), Val: payer},
		{Key: scvSymbol("payee"), Val: payee},
		{Key: scvSymbol("token"), Val: token},
		{Key: scvSymbol("amount"), Val: amount},
		{Key: scvSymbol("condition_ref"), Val: scvString(e.ConditionRef)},
		{Key: scvSymbol("status"), Val: scvStatus(e.Status)},
		{Key: scvSymbol("releasers"), Val: scvVec(releasers)},
		{Key: scvSymbol("threshold"), Val: scvU32(e.Threshold)},
		{Key: scvSymbol("refund_after"), Val: scvOptionU64(e.RefundAfter)},
		{Key: scvSymbol("refund_to"), Val: refundTo},
		{Key: scvSymbol("release_not_before"), Val: scvOptionU64(e.ReleaseNotBefore)},
		{Key: scvSymbol("notify_payee"), Val: scvBool(e.NotifyPayee)},
		{Key: scvSymbol("requires_acceptance"), Val: scvBool(e.RequiresAcceptance)},
		{Key: scvSymbol("accepted_at"), Val: scvOptionU64(e.AcceptedAt)},
		{Key: scvSymbol("attester"), Val: scvOptionBytes(e.Attester)},
	}
	if e.Payees != nil {
		payees := make([]xdr.ScVal, 0, len(e.Payees))
		for _, share := range e.Payees {
			addr, err := scvAddress(share.Payee)
			if err != nil {
				return xdr.ScVal{}, err
			}
			payees = append(payees, scvMap([]xdr.ScMapEntry{
				{Key: scvSymbol("basis_points"), Val: scvU32(share.BasisPoints)},
				{Key: scvSymbol("payee"), Val: addr},
			}))
		}
		entries = append(entries, xdr.ScMapEntry{Key: scvSymbol("payees"), Val: scvVec(payees)})
	}
	return scvMap(entries), nil
}

// vestingScheduleScVal encodes the contracttype VestingSchedule struct
// ({start: u64, end: u64, cliff: Option<u64>}). Soroban requires map keys in
// ascending order, so the entries are cliff, end, start. An absent cliff is
// written as a void value under its key, which is how the contract encodes
// Option::None in a struct field.
func vestingScheduleScVal(s VestingSchedule) xdr.ScVal {
	return scvMap([]xdr.ScMapEntry{
		{Key: scvSymbol("cliff"), Val: scvOptionU64(s.Cliff)},
		{Key: scvSymbol("end"), Val: scvU64(s.End)},
		{Key: scvSymbol("start"), Val: scvU64(s.Start)},
	})
}

// decodeVestingSchedule decodes the contracttype VestingSchedule struct. A
// missing cliff field decodes as no cliff.
func decodeVestingSchedule(v xdr.ScVal) (VestingSchedule, error) {
	fields, err := decodeMap(v)
	if err != nil {
		return VestingSchedule{}, err
	}
	var schedule VestingSchedule
	start, ok := fields["start"]
	if !ok {
		return VestingSchedule{}, fmt.Errorf("escrow: VestingSchedule missing field %q", "start")
	}
	if schedule.Start, err = decodeU64(start); err != nil {
		return VestingSchedule{}, err
	}
	end, ok := fields["end"]
	if !ok {
		return VestingSchedule{}, fmt.Errorf("escrow: VestingSchedule missing field %q", "end")
	}
	if schedule.End, err = decodeU64(end); err != nil {
		return VestingSchedule{}, err
	}
	if cliff, ok := fields["cliff"]; ok {
		if schedule.Cliff, err = decodeOptionU64(cliff); err != nil {
			return VestingSchedule{}, err
		}
	}
	return schedule, nil
}

// decodeVestingInfo decodes the contracttype VestingInfo struct returned by
// get_vesting.
func decodeVestingInfo(v xdr.ScVal) (VestingInfo, error) {
	fields, err := decodeMap(v)
	if err != nil {
		return VestingInfo{}, err
	}
	scheduleVal, ok := fields["schedule"]
	if !ok {
		return VestingInfo{}, fmt.Errorf("escrow: VestingInfo missing field %q", "schedule")
	}
	var info VestingInfo
	if info.Schedule, err = decodeVestingSchedule(scheduleVal); err != nil {
		return VestingInfo{}, err
	}
	for _, amount := range []struct {
		name string
		dest **big.Int
	}{
		{"total_amount", &info.TotalAmount},
		{"vested_amount", &info.VestedAmount},
		{"withdrawn_amount", &info.WithdrawnAmount},
		{"claimable_amount", &info.ClaimableAmount},
	} {
		field, ok := fields[amount.name]
		if !ok {
			return VestingInfo{}, fmt.Errorf("escrow: VestingInfo missing field %q", amount.name)
		}
		if *amount.dest, err = decodeI128(field); err != nil {
			return VestingInfo{}, err
		}
	}
	return info, nil
}

// vestingInfoScVal is the inverse of decodeVestingInfo, with keys in the sorted
// order Soroban requires. It is used by unit tests.
func vestingInfoScVal(info VestingInfo) (xdr.ScVal, error) {
	entries := []xdr.ScMapEntry{
		{Key: scvSymbol("claimable_amount")},
		{Key: scvSymbol("schedule"), Val: vestingScheduleScVal(info.Schedule)},
		{Key: scvSymbol("total_amount")},
		{Key: scvSymbol("vested_amount")},
		{Key: scvSymbol("withdrawn_amount")},
	}
	amounts := map[string]*big.Int{
		"claimable_amount": info.ClaimableAmount,
		"total_amount":     info.TotalAmount,
		"vested_amount":    info.VestedAmount,
		"withdrawn_amount": info.WithdrawnAmount,
	}
	for i := range entries {
		amount, ok := amounts[string(*entries[i].Key.Sym)]
		if !ok {
			continue
		}
		val, err := scvI128(amount)
		if err != nil {
			return xdr.ScVal{}, err
		}
		entries[i].Val = val
	}
	return scvMap(entries), nil
}

// decodeRecurringSchedule decodes the contracttype RecurringSchedule struct
// returned by get_schedule (issue #115, ADR 0015).
func decodeRecurringSchedule(v xdr.ScVal) (*RecurringSchedule, error) {
	fields, err := decodeMap(v)
	if err != nil {
		return nil, err
	}
	required := func(name string) (xdr.ScVal, error) {
		field, ok := fields[name]
		if !ok {
			return xdr.ScVal{}, fmt.Errorf("escrow: RecurringSchedule missing field %q", name)
		}
		return field, nil
	}

	var schedule RecurringSchedule
	payer, err := required("payer")
	if err != nil {
		return nil, err
	}
	if schedule.Payer, err = decodeAddress(payer); err != nil {
		return nil, err
	}
	payee, err := required("payee")
	if err != nil {
		return nil, err
	}
	if schedule.Payee, err = decodeAddress(payee); err != nil {
		return nil, err
	}
	token, err := required("token")
	if err != nil {
		return nil, err
	}
	if schedule.Token, err = decodeAddress(token); err != nil {
		return nil, err
	}
	amount, err := required("amount")
	if err != nil {
		return nil, err
	}
	if schedule.Amount, err = decodeI128(amount); err != nil {
		return nil, err
	}
	condRef, err := required("condition_ref")
	if err != nil {
		return nil, err
	}
	if schedule.ConditionRef, err = decodeString(condRef); err != nil {
		return nil, err
	}
	releaser, err := required("releaser")
	if err != nil {
		return nil, err
	}
	if schedule.Releaser, err = decodeAddress(releaser); err != nil {
		return nil, err
	}
	refundAfterSeconds, err := required("refund_after_seconds")
	if err != nil {
		return nil, err
	}
	if schedule.RefundAfterSeconds, err = decodeOptionU64(refundAfterSeconds); err != nil {
		return nil, err
	}
	periodSeconds, err := required("period_seconds")
	if err != nil {
		return nil, err
	}
	if schedule.PeriodSeconds, err = decodeU64(periodSeconds); err != nil {
		return nil, err
	}
	totalPeriods, err := required("total_periods")
	if err != nil {
		return nil, err
	}
	if schedule.TotalPeriods, err = decodeU32(totalPeriods); err != nil {
		return nil, err
	}
	periodsFunded, err := required("periods_funded")
	if err != nil {
		return nil, err
	}
	if schedule.PeriodsFunded, err = decodeU32(periodsFunded); err != nil {
		return nil, err
	}
	nextDue, err := required("next_due")
	if err != nil {
		return nil, err
	}
	if schedule.NextDue, err = decodeU64(nextDue); err != nil {
		return nil, err
	}
	cancelled, err := required("cancelled")
	if err != nil {
		return nil, err
	}
	if schedule.Cancelled, err = decodeBool(cancelled); err != nil {
		return nil, err
	}
	return &schedule, nil
}

// recurringScheduleScVal is the inverse of decodeRecurringSchedule, with keys
// in the ascending symbol order Soroban requires. Used by unit tests.
func recurringScheduleScVal(s RecurringSchedule) (xdr.ScVal, error) {
	payer, err := scvAddress(s.Payer)
	if err != nil {
		return xdr.ScVal{}, err
	}
	payee, err := scvAddress(s.Payee)
	if err != nil {
		return xdr.ScVal{}, err
	}
	token, err := scvAddress(s.Token)
	if err != nil {
		return xdr.ScVal{}, err
	}
	amount, err := scvI128(s.Amount)
	if err != nil {
		return xdr.ScVal{}, err
	}
	releaser, err := scvAddress(s.Releaser)
	if err != nil {
		return xdr.ScVal{}, err
	}
	return scvMap([]xdr.ScMapEntry{
		{Key: scvSymbol("amount"), Val: amount},
		{Key: scvSymbol("cancelled"), Val: scvBool(s.Cancelled)},
		{Key: scvSymbol("condition_ref"), Val: scvString(s.ConditionRef)},
		{Key: scvSymbol("next_due"), Val: scvU64(s.NextDue)},
		{Key: scvSymbol("payee"), Val: payee},
		{Key: scvSymbol("payer"), Val: payer},
		{Key: scvSymbol("period_seconds"), Val: scvU64(s.PeriodSeconds)},
		{Key: scvSymbol("periods_funded"), Val: scvU32(s.PeriodsFunded)},
		{Key: scvSymbol("refund_after_seconds"), Val: scvOptionU64(s.RefundAfterSeconds)},
		{Key: scvSymbol("releaser"), Val: releaser},
		{Key: scvSymbol("token"), Val: token},
		{Key: scvSymbol("total_periods"), Val: scvU32(s.TotalPeriods)},
	}), nil
}
