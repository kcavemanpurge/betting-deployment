function ensureCurrentSpendDay() {
  const today = new Date().toISOString().slice(0, 10);
  if (state.balances.spendDate !== today) {
    state.balances.dailySpend = 0;
    state.balances.spendDate = today;
  }
}

function settleWager(entryId, won, finalMultiplier) {
  const item = state.history.find((h) => h.id === entryId);
  if (!item || item.outcome !== 'PENDING') return item ?? null;

  const mult = Number(finalMultiplier ?? item.oddsOrMultiplier);
  if (!Number.isFinite(mult) || mult <= 0) return item;

  if (won) {
    const payout = Number((item.stakeAmount * mult).toFixed(4));
    item.outcome = 'WON';
    item.payoutAmount = payout;
    state.balances.profit = Number((state.balances.profit + payout).toFixed(4));
  } else {
    item.outcome = item.marketType === 'AVIATOR' ? 'CRASHED' : 'LOST';
    item.payoutAmount = 0;
  }

  persistBetState();
  return item;
}