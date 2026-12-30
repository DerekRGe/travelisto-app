import { noAssistant } from "@/lib/assistant";
import { usePeople } from "@/lib/people";
import { useSwitch } from "@/lib/switches";

/** May this person close what waits for an assistant that will never come? A trip owner who can write, on a copy that runs none (roadmap G.10). */
export function useFinishByHand(): boolean {
  const people = usePeople();
  const on = useSwitch("finish-by-hand");
  return on && noAssistant(people.state?.triage) && !!people.viewer?.admin && !people.readOnly;
}
