# Usage events of queued writes

The app's queued writes each declare a usage-event name (`app/src/lib/write-queue.ts`). An Undo is recorded as the same name with detail `undo`. `app/src/lib/write-queue.usage.test.tsx` keeps this list equal to the code: it fails when a write kind records a name that is not here, or this list names one that no write kind records.

<!-- write-usage:start -->
`approval.set` (approve / changes / choose), `approval.withdraw`, `availability.add`, `availability.delete`, `availability.update`, `booking.owner` (set / clear), `booking.party` (set / reset), `checkin.add`, `checkin.delete`, `comment.add`, `comment.delete`, `day.change` (edit / instead / put-back), `email.done`, `feedback.send`, `idea.add`, `idea.delete`, `idea.update` (the new status), `photo.request`, `photo.request.cancel`, `prep.add`, `prep.audience`, `prep.override` (the state, or clear), `prep.remove`, `plan.write` (the kind of change: put / delete / order…), `prep.tick`, `prep.untick`, `spend.dismiss` (the reason, or clear), `stop.edit` (add / drop / move / retime / note), `stop.edit.restore`, `stop.edit.revert`, `stop.outcome` (done / skipped / clear), `stop.reorder`, `stop.reorder_reset`, `vote.clear`, `vote.set`
<!-- write-usage:end -->
