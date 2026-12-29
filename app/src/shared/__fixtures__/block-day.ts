/** The block fixture day (./block-day.md) and the coordinates of the shops it names, for tests. */
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { DayFrontMatter } from "../schema";

/** Real rows of data/shopping.csv (coordinates as stored, WGS-84), and one restaurant. */
export const SHOPS = {
  "sh-pop-mart": { status: "chosen", lat: 31.236428, lng: 121.471214 },
  "sh-miniso-land": { status: "chosen", lat: 31.237868, lng: 121.476706 },
  "sh-adidas-nje800": { status: "shortlisted", lat: 31.2356, lng: 121.4733 },
  "sh-jellycat-looknow": { status: "chosen", lat: 31.209344, lng: 121.435411 },
  "sh-tagi": { status: "chosen", lat: 31.213818, lng: 121.441826 },
  "sh-anfu-road": { status: "shortlisted", lat: 31.215057, lng: 121.43577 },
  "sh-wiggle-wiggle-anfu": { status: "suggested", lat: 31.2162, lng: 121.4412 },
  "sh-wukang-mansion-souvenirs": { status: "suggested", lat: 31.206256, lng: 121.433729 },
  "sh-haus-nowhere": { status: "shortlisted", lat: 31.220092, lng: 121.457503 },
  "sh-tx-huaihai": { status: "shortlisted", lat: 31.222391, lng: 121.464331 },
  "sh-hai550": { status: "shortlisted", lat: 31.2219, lng: 121.4643 },
  "sh-dumpling": { status: "shortlisted", lat: 31.2272, lng: 121.4921 },
} as Record<string, { status: string; lat: number; lng: number }>;

/** The fixture day, parsed as the build parses a day file. */
export function fixtureDay() {
  const { data } = matter(fs.readFileSync(path.join(__dirname, "block-day.md"), "utf8"));
  return DayFrontMatter.parse(data);
}
