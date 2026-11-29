import { expect, it, vi } from 'vitest';
import { getLogger, LoggerNames } from 'livekit-client';
import { handleRoomChannelLogging, isRecoverableChannelClose } from './room-logging';

it('downgrades only the known lossy close and preserves other errors', () => {
  expect(
    isRecoverableChannelClose("publisher data channel 'DATA_TRACK_LOSSY' closed unexpectedly"),
  ).toBe(true);
  expect(isRecoverableChannelClose('Different engine error')).toBe(false);
  const logger = getLogger(LoggerNames.Engine);
  const restore = handleRoomChannelLogging();
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  try {
    logger.error("publisher data channel 'DATA_TRACK_LOSSY' closed unexpectedly");
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
    restore();
  }
});
