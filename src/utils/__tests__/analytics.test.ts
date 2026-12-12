import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  logPerformanceOptimizationInteraction,
  PERFORMANCE_OPTIMIZATION_ANALYTICS_MESSAGE,
} from '../analytics';

describe('Performance Optimization analytics ping', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs the exact standardized non-PII message with no extra arguments', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    logPerformanceOptimizationInteraction();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(
      '[Analytics] User interacted with Performance Optimization'
    );
    expect(PERFORMANCE_OPTIMIZATION_ANALYTICS_MESSAGE).toBe(
      '[Analytics] User interacted with Performance Optimization'
    );
  });
});
