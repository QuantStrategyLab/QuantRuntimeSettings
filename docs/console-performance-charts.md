# Portfolio returns

The overview draws the server's `GET /api/desk/portfolio` report.
It compares portfolio performance with the Nasdaq 100, S&P 500, Dow Jones
and Russell 2000. A missing close leaves a gap. The server uses separate
price, split and dividend observations under the
[benchmark policy](market-benchmark-revision-policy.md).

## Cash flow and coverage

A deposit increases value without creating a gain. A withdrawal reduces
value without creating a loss. Dividends and fees affect performance.
With end-of-period flows, the interval return is
`(end value - net external flow) / start value - 1`. A deposit of 100
taking a value of 100 to 200 produces a zero return.

An explicit zero flow requires evidence for the interval. Positions, trades
and changes in cash cannot prove that the account had no external flows.
Check method, currency, date bounds and coverage before comparing returns.
A missing series or incomplete interval cannot establish a qualified return.

[IBKR interval returns](ibkr-period-return.md) cover their stated period.
They cannot supply missing daily observations. Indicative FX rates cannot
qualify a combined return. [The Desk contract](desk-n1-read-projection-contract.md)
describes partial and unavailable reads.
