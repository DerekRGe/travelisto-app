---
# A test fixture, not a trip day: an Eastport afternoon planned as a shopping block (src/shared/blocks.ts).
# Used by src/shared/blocks.test.ts and src/shared/stop-edits.blocks.test.ts. Ids are real rows of data/shopping.csv.
date: "2026-11-18"
city: "eastport"
title: "Fixture: a shopping afternoon"
status: "planned"
stops:
  - time: "11:30"
    end: "12:45"
    title: "Lunch: Dumpling Steamed Bun 南翔馒头店"
    kind: "meal"
    ref: "sh-dumpling"
  - time: 13:00
    end: 18:00
    title: "Shopping · Anfu Road area"
    kind: "shopping"
    ref: "sh-anfu-road"
    refs: [sh-jellycat-looknow, sh-tagi, sh-wiggle-wiggle-anfu, sh-wukang-mansion-souvenirs]
  - time: "19:00"
    title: "Dinner"
    kind: "meal"
---
A fixture day: an afternoon of shops near each other from 13:00 to 18:00 with no time per shop, then dinner at 19:00.
