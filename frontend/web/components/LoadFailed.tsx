import { Button } from "@/components/Button";
import { MascotState } from "@/components/MascotState";

/**
 * Shown when the account's presentations could not be loaded. It replaces the
 * empty and "not found" states, which would wrongly suggest nothing exists.
 */
export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <MascotState tone="error" message="Your presentations couldn’t load." detail={message}>
      <Button onClick={onRetry}>Try again</Button>
    </MascotState>
  );
}
