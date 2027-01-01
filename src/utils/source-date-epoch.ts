export function getSourceDateEpoch(): Date | undefined {
  const value = process.env.SOURCE_DATE_EPOCH?.trim();
  if (value === undefined) {
    return;
  }

  const seconds = Number(value);
  const date =
    value.trim() === ""
      ? new Date(Number.NaN)
      : Number.isNaN(seconds)
        ? parseISODate(value)
        : new Date(seconds * 1000);
  if (!date || !Number.isFinite(date.getTime())) {
    throw new TypeError(
      `Invalid \`SOURCE_DATE_EPOCH\` value ${JSON.stringify(value)}. Expected a number of seconds since the Unix epoch or an ISO 8601 date within the JavaScript Date range.`
    );
  }
  return date;
}

function parseISODate(value: string): Date | undefined {
  const matches =
    /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2}))?$/.exec(
      value
    );
  if (!matches) {
    return;
  }
  const year = Number(matches[1]);
  const month = Number(matches[2]);
  const day = Number(matches[3]);
  const dayLimit = new Date(0);
  dayLimit.setUTCFullYear(year, month, 0);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > dayLimit.getUTCDate() ||
    (matches[4] !== undefined &&
      (Number(matches[4]) > 23 || Number(matches[5]) > 59 || Number(matches[6]) > 59))
  ) {
    return;
  }
  const zone = matches[8];
  if (zone && zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) {
    return;
  }
  return new Date(matches[4] === undefined ? `${value}T00:00:00Z` : value);
}
