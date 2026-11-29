import { bandKey } from "./timetable.js";

export function sameTimetableValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function mergeTimetables(base, local, remote, preferLocal = false) {
  let conflict = false;

  function choose(before, mine, theirs) {
    if (sameTimetableValue(mine, before)) return theirs;
    if (sameTimetableValue(theirs, before) || sameTimetableValue(mine, theirs)) return mine;
    conflict = true;
    return preferLocal ? mine : theirs;
  }

  function mergeBands(before, mine, theirs) {
    const beforeKeys = before.map(({ name }) => bandKey(name));
    const mineByKey = new Map(mine.map((band) => [bandKey(band.name), band]));
    const theirsByKey = new Map(theirs.map((band) => [bandKey(band.name), band]));
    const beforeByKey = new Map(beforeKeys.map((key, index) => [key, before[index]]));
    const order = choose(beforeKeys, [...mineByKey.keys()], [...theirsByKey.keys()]);
    return order.map((key) => {
      const previous = beforeByKey.get(key);
      const localBand = mineByKey.get(key);
      const remoteBand = theirsByKey.get(key);
      return {
        name: choose(previous.name, localBand.name, remoteBand.name),
        duration: choose(previous.duration, localBand.duration, remoteBand.duration),
      };
    });
  }

  const sameDays = base.days.length === local.days.length && base.days.length === remote.days.length;
  const membership = (bands) => bands.map(({ name }) => bandKey(name)).sort();
  const changedMembership = sameDays && base.days.some(({ bands }, index) =>
    !sameTimetableValue(membership(bands), membership(local.days[index].bands))
    || !sameTimetableValue(membership(bands), membership(remote.days[index].bands)));
  const lists = changedMembership
    ? choose(...[base, local, remote].map((timetable) => timetable.days.map(({ bands }) => bands)))
    : null;
  const days = sameDays
    ? base.days.map((before, index) => {
      const mine = local.days[index];
      const theirs = remote.days[index];
      return {
        start: choose(before.start, mine.start, theirs.start),
        changeover: choose(before.changeover, mine.changeover, theirs.changeover),
        bands: lists ? lists[index] : mergeBands(before.bands, mine.bands, theirs.bands),
      };
    })
    : choose(base.days, local.days, remote.days);
  return { schedule: { days }, conflict };
}
