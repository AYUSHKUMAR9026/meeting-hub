import { getLogger, LoggerNames } from 'livekit-client';

export function isRecoverableChannelClose(message: unknown): boolean {
  return (
    typeof message === 'string' &&
    message.endsWith("publisher data channel 'DATA_TRACK_LOSSY' closed unexpectedly")
  );
}

/** The SDK logs this as an error during teardown/reconnect. Keep other errors intact. */
export function handleRoomChannelLogging() {
  const logger = getLogger(LoggerNames.Engine);
  const original = logger.methodFactory;
  logger.methodFactory = (method, level, name) => {
    const raw = original(method, level, name);
    return (...args: unknown[]) => {
      if (method === 'error' && isRecoverableChannelClose(args[0])) {
        logger.warn(
          'LiveKit lossy data channel closed; room connection state determines recovery.',
        );
      } else raw(...args);
    };
  };
  logger.setLevel(logger.getLevel());
  return () => {
    logger.methodFactory = original;
    logger.setLevel(logger.getLevel());
  };
}
