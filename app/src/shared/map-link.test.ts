import { describe, expect, it } from "vitest";
import { gcjToWgs, isShortMapLink, linkIn, readMapLink, redirectTarget } from "./map-link";

const near = (a: number | undefined, b: number, d = 1e-4) => expect(Math.abs((a ?? 999) - b)).toBeLessThan(d);

describe("readMapLink: Google", () => {
  it("prefers the place's own pin to the map's centre", () => {
    const p = readMapLink("https://www.google.com/maps/place/Eiffel+Tower/@48.8600,2.3000,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d48.8583701!4d2.2944813");
    expect(p).toEqual({ lat: 48.8583701, lng: 2.2944813, from: "google" });
  });
  it("reads @lat,lng, q=, query=, ll= and destination=", () => {
    expect(readMapLink("https://www.google.com/maps/@-33.8568,151.2153,15z")).toMatchObject({ lat: -33.8568, lng: 151.2153 });
    expect(readMapLink("https://maps.google.com/?q=35.6586,139.7454")).toMatchObject({ lat: 35.6586, lng: 139.7454 });
    expect(readMapLink("https://www.google.com/maps/search/?api=1&query=35.6586%2C139.7454")).toMatchObject({ lat: 35.6586, lng: 139.7454 });
    expect(readMapLink("https://maps.google.com/maps?ll=40.7484,-73.9857&z=14")).toMatchObject({ lat: 40.7484, lng: -73.9857 });
    expect(readMapLink("https://www.google.com/maps/dir/?api=1&destination=51.5007,-0.1246")).toMatchObject({ lat: 51.5007, lng: -0.1246 });
  });
  it("finds the address inside a consent page's continue= link", () => {
    const inner = encodeURIComponent("https://www.google.com/maps/place/X/@41.4036,2.1744,17z");
    expect(readMapLink(`https://consent.google.com/ml?continue=${inner}&gl=DE`)).toMatchObject({ lat: 41.4036, lng: 2.1744 });
  });
  it("has nothing for a link to a name only", () => {
    expect(readMapLink("https://www.google.com/maps/place/Some+Cafe")).toBeNull();
    expect(readMapLink("https://www.google.com/maps/search/?api=1&query=Some+Cafe")).toBeNull();
  });
});

describe("readMapLink: Apple", () => {
  it("reads ll=, coordinate= and q=lat,lng", () => {
    expect(readMapLink("https://maps.apple.com/?ll=37.3349,-122.0090&q=Apple%20Park")).toEqual({ lat: 37.3349, lng: -122.009, from: "apple" });
    expect(readMapLink("https://maps.apple.com/place?coordinate=48.8584,2.2945&name=Tower")).toMatchObject({ lat: 48.8584, lng: 2.2945 });
    expect(readMapLink("https://maps.apple.com/?q=48.8584,2.2945")).toMatchObject({ lat: 48.8584, lng: 2.2945 });
  });
  it("finds the link in the text Apple's Share gives", () => {
    expect(readMapLink("Cafe Foo https://maps.apple.com/?ll=1.2833,103.8607&q=Cafe")).toMatchObject({ lat: 1.2833, lng: 103.8607 });
  });
  it("has nothing for a place-id link", () => {
    expect(readMapLink("https://maps.apple.com/place?place-id=I1234&address=x")).toBeNull();
  });
});

describe("readMapLink: Amap", () => {
  it("reads lng,lat (that order) and converts GCJ-02 to WGS-84", () => {
    const p = readMapLink("https://uri.amap.com/marker?position=116.397428,39.90923&name=x");
    expect(p?.from).toBe("amap");
    near(p?.lat, 39.908, 2e-3);
    near(p?.lng, 116.391, 2e-3);
    expect(p?.lat).not.toBe(39.90923);
  });
  it("keeps WGS-84 when the link says so", () => {
    expect(readMapLink("https://uri.amap.com/marker?position=116.397428,39.90923&coordinate=wgs84")).toMatchObject({ lat: 39.90923, lng: 116.397428 });
  });
  it("reads location= and the lat/lon form", () => {
    expect(readMapLink("https://ditu.amap.com/regeo?location=121.4737,31.2304")?.from).toBe("amap");
    expect(readMapLink("https://www.amap.com/?lat=31.2304&lon=121.4737")?.from).toBe("amap");
  });
  it("leaves a place outside the shifted region as it is", () => {
    expect(readMapLink("https://uri.amap.com/marker?position=2.2945,48.8584")).toMatchObject({ lat: 48.8584, lng: 2.2945 });
  });
});

describe("readMapLink: others", () => {
  it("reads geo: links", () => {
    expect(readMapLink("geo:48.8584,2.2945?q=Tower")).toEqual({ lat: 48.8584, lng: 2.2945, from: "geo" });
  });
  it("reads any query value that is a lat,lng pair, or a pair in the path", () => {
    expect(readMapLink("https://www.openstreetmap.org/?mlat=1&where=51.5,-0.12")).toMatchObject({ lat: 51.5, lng: -0.12, from: "other" });
    expect(readMapLink("https://example.org/map/35.6586,139.7454")).toMatchObject({ lat: 35.6586, lng: 139.7454 });
  });
  it.each(["+", "%2B"])("reads a coordinate path with a %s separator while keeping query parsing", (separator) => {
    const path = `https://www.google.com/maps/place/-33.8568${separator}151.2153`;
    expect(readMapLink(path)).toEqual({ lat: -33.8568, lng: 151.2153, from: "google" });
    expect(readMapLink(`${path}?q=51.5+-0.12`)).toEqual({ lat: 51.5, lng: -0.12, from: "google" });
  });
  it("refuses impossible and empty values", () => {
    expect(readMapLink("https://maps.google.com/?q=95.0,10.0")).toBeNull();
    expect(readMapLink("https://maps.google.com/?q=0,0")).toBeNull();
    expect(readMapLink("")).toBeNull();
    expect(readMapLink("not a link at all")).toBeNull();
  });
});

describe("short links and what may be followed", () => {
  it("names the short links", () => {
    for (const l of ["https://maps.app.goo.gl/abc123", "https://goo.gl/maps/xyz", "https://surl.amap.com/abc", "https://maps.apple/p/abc"]) expect(isShortMapLink(l), l).toBe(true);
    for (const l of ["https://goo.gl/other", "https://www.google.com/maps/@1,2,3z", "https://evil.example/maps"]) expect(isShortMapLink(l), l).toBe(false);
  });
  it("follows only https to known map hosts", () => {
    for (const ok of ["https://maps.app.goo.gl/x", "https://www.google.com/maps/place/x", "https://www.google.co.uk/maps/x", "https://consent.google.com/ml", "https://surl.amap.com/x", "https://www.amap.com/place/x", "https://maps.apple.com/?x"]) expect(redirectTarget(ok), ok).not.toBeNull();
    for (const bad of ["http://maps.app.goo.gl/x", "https://169.254.169.254/", "https://evil.example/", "https://maps.app.goo.gl.evil.example/", "https://google.com.evil.example/", "https://user:pw@www.google.com/", "https://www.google.com:8443/", "https://localhost/", "https://evilgoogle.com/"]) expect(redirectTarget(bad), bad).toBeNull();
  });
});

describe("helpers", () => {
  it("finds the first link in a text", () => {
    expect(linkIn("Meet at https://maps.apple.com/?ll=1,2 (ok)")).toBe("https://maps.apple.com/?ll=1,2");
    expect(linkIn("maps.app.goo.gl/abc")).toBe("https://maps.app.goo.gl/abc");
    expect(linkIn("   ")).toBeNull();
  });
  it("shifts a point inside the shifted region and leaves one outside it", () => {
    const [lat, lng] = gcjToWgs(31.2304, 121.4737);
    expect(Math.abs(lat - 31.2304)).toBeGreaterThan(5e-4);
    expect(gcjToWgs(48.8584, 2.2945)).toEqual([48.8584, 2.2945]);
    expect(lng).not.toBe(121.4737);
  });
});
