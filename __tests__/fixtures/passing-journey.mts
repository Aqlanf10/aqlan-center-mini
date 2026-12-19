// A TS-only construct confirms that this child uses the project loader.
enum JourneyResult { Success = 0 }
process.exit(JourneyResult.Success);
