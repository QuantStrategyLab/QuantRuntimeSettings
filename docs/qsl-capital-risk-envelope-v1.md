# Capital risk envelope reference

The [pilot preregistration](quant/pilot-preregistration.md) cites these
definitions under `ENVELOPE-V1-DOC`. The record describes a research comparison.
It supplies no live settings.

## 2.1 Three multipliers

The legacy envelope clamps `capital_scale * vol_scale * dd_scale` to [0, 1].
The factors limit allocation, volatility and drawdown exposure respectively.
The volatility factor is the smaller of 1 and target divided by realized
volatility. Older calculations used 1 for an absent volatility observation.
The [definitions contract](quant/definitions-contract.md) specifies when
missing data must block evaluation.

## 3. Capital tiers

The legacy model used fixed equity bands. The pilot defines its own drawdown
brakes. Its P-B comparison uses a factor of 1 below half the brake, 0.5
from half the brake up to the brake, and 0 at or above it. The registered
ceilings for Conservative, Balanced and Aggressive are 10%, 15% and 25%,
each bounded by Red. The preregistration defines the re-entry rule.
