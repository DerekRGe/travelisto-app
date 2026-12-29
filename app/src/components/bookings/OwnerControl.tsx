/**
 * Who is booking a to-book item: the owner's avatar (tap to hand it to someone else or release it), or an
 * "I'll book this" button that claims it in one tap. Queued with Undo. Never shown to family (they have no
 * bookings), and not for flights: each person books their own.
 */
import { t } from "@/i18n";
import { Avatar } from "@/components/Avatar";
import { RowMenu } from "@/components/ui/RowMenu";
import { usePeople } from "@/lib/people";
import { explainReadOnly } from "@/lib/read-only";

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 38)}…` : s);

export function OwnerControl({ id, title }: { id: string; title: string }) {
  const people = usePeople();
  const b = t.money.bookings;
  const me = people.me?.name;
  if (!people.isTraveler || !me) return null;
  const ownerRow = people.itemOwners.get(id);
  const owner = ownerRow?.owner;
  const ownerIsMe = people.isMe(ownerRow?.owner_id, owner);
  const set = (name: string | null, toast: string) => void people.setItemOwner(id, name, { toast }).catch(() => {});
  if (!owner)
    return (
      <button type="button" onClick={() => (people.readOnly ? explainReadOnly(people, t.prepare.signInBody) : set(me, b.ownerClaimed(short(title))))} className="btn btn-secondary btn-sm shrink-0">
        {b.illBookThis}
      </button>
    );
  const others = people.travelers.filter((n) => n !== owner);
  return (
    <RowMenu
      label={b.ownerChange(owner)}
      heading={b.ownerMenu}
      trigger={<Avatar name={owner} size={28} decorative />}
      items={[
        ...(!ownerIsMe ? [{ id: "me", label: b.illBookThis, strong: true, onSelect: () => set(me, b.ownerClaimed(short(title))) }] : []),
        ...others.filter((n) => n !== me).map((n) => ({ id: n, label: b.ownerHandTo(n), onSelect: () => set(n, b.ownerHanded(n)) })),
        { id: "release", label: b.ownerRelease, onSelect: () => set(null, b.ownerReleased) },
      ]}
    />
  );
}
