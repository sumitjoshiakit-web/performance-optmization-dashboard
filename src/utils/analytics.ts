export const PERFORMANCE_OPTIMIZATION_ANALYTICS_MESSAGE =
  '[Analytics] User interacted with Performance Optimization';

/**
 * Emits a standardized, non-PII analytics ping after a primary user action
 * completes successfully. Call strictly on verified success branches—never
 * before an action completes, on validation failure, on conflict, or on error.
 */
export function logPerformanceOptimizationInteraction(): void {
  console.log(PERFORMANCE_OPTIMIZATION_ANALYTICS_MESSAGE);
}
