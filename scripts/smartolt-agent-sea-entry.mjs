import { main } from './smartolt-agent.mjs';

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      scope: 'smartolt-agent',
      action: 'fatal',
      error: err?.message || 'Fatal error',
    });
    process.stderr.write(`${line}\n`);
    process.exitCode = 1;
  });
