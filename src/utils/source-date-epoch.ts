export function getSourceDateEpoch(): Date | undefined {
  const value = process.env.SOURCE_DATE_EPOCH;
  if (value === undefined) {
    return;
  }

  const seconds = Number(value);
  const milliseconds =
    value.trim() === "" ? Number.NaN : Number.isNaN(seconds) ? Date.parse(value) : seconds * 1000;
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError(
      `Invalid \`SOURCE_DATE_EPOCH\` value ${JSON.stringify(value)}. Expected a number of seconds since the Unix epoch or an ISO 8601 date within the JavaScript Date range.`
    );
  }
  return date;
}
