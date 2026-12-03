import { loadConfigOrExit } from './lib/config';
import { createLogger } from './lib/logger';
import { activeProviders } from './lib/generation';
import { emailTransportStartupLine } from './lib/mailer';
import { registerShutdown } from './lib/shutdown';
import { startWorkerRuntime } from './worker-runtime';

const config = loadConfigOrExit();
const logger = createLogger(config, { process: 'worker' });
logger.info({}, emailTransportStartupLine(config));
const providers = activeProviders(config);
logger.info(
  providers,
  `transcription: ${providers.transcription.provider} (${providers.transcription.model}), llm: ${providers.llm.provider} (${providers.llm.model})`,
);
const runtime = await startWorkerRuntime(config, logger);

registerShutdown(logger, config.SHUTDOWN_TIMEOUT_MS, () => runtime.close());
