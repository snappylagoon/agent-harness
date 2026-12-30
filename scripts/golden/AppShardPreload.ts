// Only the Golden app shard driver enables this private resource telemetry.
if (process.env.GOLDEN_APP_SHARD === "1") {
  const sample = (): void => { process.stdout.write(`GOLDEN_APP_RSS ${process.memoryUsage().rss}\n`); };
  sample();
  setInterval(sample, 1000).unref();
}
