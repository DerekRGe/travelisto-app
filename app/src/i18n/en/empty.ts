/**
 * What an empty page says (D.12). Each page has three versions, one per role (lib/empty-role.ts): the title and the sentence say
 * what will appear here, and `step` is the one thing this person can do about it; a follower never has one. Plain words:
 * no "layers", no "ballot", and nothing here says "vote".
 */
export const empty = {
  /** Prepare's "Before we go" list with nothing left in it (roadmap D.8): one sentence, no seal, no empty rings. */
  beforeGo: {
    owner: { title: "Nothing left to do before we go", body: "New tasks, bookings and payments show here with their dates." },
    traveler: { title: "Nothing left to do before we go", body: "New tasks, bookings and payments show here with their dates." },
    follower: { title: "Nothing left to do before we go" },
  },
  days: {
    owner: { title: "The days are not planned yet", body: "Each day shows here once it has a place. Start with the route.", step: "Plan the days" },
    traveler: { title: "The days are not planned yet", body: "Each day shows here once it has a place. The ideas you drop help shape the route.", step: "Drop an idea" },
    follower: { title: "The days are not planned yet", body: "Each day shows here once the travelers have planned it." },
  },
  map: {
    owner: { title: "Nothing on the map yet", body: "Places show here once they are picked.", step: "Add a place" },
    traveler: { title: "Nothing on the map yet", body: "Places show here once they are picked.", step: "Drop an idea" },
    follower: { title: "Nothing on the map yet", body: "Places show here once the travelers have picked them." },
  },
  /** The Documents page (roadmap F.4; words from docs/evidence/F.2). Only owners add (decided 2026-12-09), so only they get the step. */
  documents: {
    owner: {
      title: "No documents yet",
      body: "Add a PDF for the group to read, like a packing list or how to get through the airport. Everyone can keep it on their phone for when there's no signal.",
      step: "Add a document",
    },
    traveler: { title: "No documents yet", body: "When an owner adds a PDF for the trip, like a packing list, it shows here." },
    follower: { title: "No documents yet" },
  },
  journal: {
    owner: { title: "No posts yet", body: "Write what happened: a meal, a show, a view. Link it to the plan and it shows on that stop too.", step: "Write the first post" },
    traveler: { title: "No posts yet", body: "Write what happened: a meal, a show, a view. Link it to the plan and it shows on that stop too.", step: "Write the first post" },
    follower: { title: "No posts yet", body: "Posts from the travelers will show here as the trip goes on." },
  },
  keepsake: {
    owner: { title: "Nothing has been written down yet", body: "Posts, photos and the places we went to show here, day by day.", step: "Write a post" },
    traveler: { title: "Nothing has been written down yet", body: "Posts, photos and the places we went to show here, day by day.", step: "Write a post" },
    follower: { title: "Nothing has been written down yet", body: "Posts, photos and the places the travelers went to show here, day by day." },
  },
  ideas: {
    owner: { title: "No ideas yet", body: "Paste a link or type a few words in the box above. Everyone on the trip can see it." },
    traveler: { title: "No ideas yet", body: "Paste a link or type a few words in the box above. Everyone on the trip can see it." },
    follower: { title: "No ideas yet", body: "Ideas from the travelers show here." },
  },
  /** Ideas when this person has none of their own but others have some (the page names how many). */
  ideasYoursEmpty: {
    title: "You have not dropped an idea yet",
    body: (n: number) => (n === 1 ? "1 idea from someone else is in Everyone's." : `${n} ideas from others are in Everyone's.`),
    step: "Show everyone's",
  },
  decisions: {
    owner: { title: "Nothing decided or waiting yet", body: "When the group settles something, it is written down here with the date.", step: "Drop an idea" },
    traveler: { title: "Nothing decided or waiting yet", body: "When the group settles something, it is written down here with the date.", step: "Drop an idea" },
    follower: { title: "Nothing decided or waiting yet", body: "When the group settles something, it is written down here with the date." },
  },
  /** The parts of Decisions when only one of its two lists is empty. */
  noOpenQuestions: "No open questions",
  noDecisionsYet: "Nothing decided yet",
  people: {
    noTravelers: "No travelers yet. Invite them above.",
    noFollowers: "No followers yet. Invite them above.",
  },
  /** Home's "needs action" block on a trip with no route yet (it must not say the trip is all done). */
  home: {
    title: "Nothing to book yet",
    body: "Bookings and deadlines show here once the route is chosen.",
    step: "Drop an idea",
  },
};
