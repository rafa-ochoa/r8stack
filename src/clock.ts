// How far ahead of this machine's clock a recorded date may be before it is
// treated as wrong. Clocks differ a little between machines; a date further
// ahead would make any receipt, report or proof look brand new.
export const CLOCK_SKEW_MS = 60_000;

export const isInTheFuture = (date: string, now: Date): boolean => Date.parse(date) > now.getTime() + CLOCK_SKEW_MS;
