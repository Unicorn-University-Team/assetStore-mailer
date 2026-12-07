import { app } from './app';
import { env } from './config/env';
import { createMailer } from './mailer';
import { startWorker } from './worker';

const mailer = createMailer();
const server = app.listen(env.port, () => {
  console.log(`Mailer is running on port ${env.port} (${env.nodeEnv}, mailer: ${mailer.kind})`);
});
const stopWorker = startWorker(mailer);

// Kubernetes sends SIGTERM before it stops the pod: finish the round in progress, then exit.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close();
    void stopWorker().finally(() => process.exit(0));
  });
}
