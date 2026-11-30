let matched = false;

export function beginComponentSelection() {
  matched = false;
}

export function selectComponent(name: string): boolean {
  const selected = process.env.CHECK_STEP;
  if (!selected) return true;
  if (selected !== name) return false;
  matched = true;
  return true;
}

export function assertComponentSelected() {
  if (process.env.CHECK_STEP && !matched)
    throw new Error(`No grouped check matched the requested step: ${process.env.CHECK_STEP}`);
}
