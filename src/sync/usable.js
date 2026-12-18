// Which downloaded files are worth comparing at all.
//
// A file with only a handful of lines (a signs-and-songs track, a broken
// upload) can line up with anything by chance, so it gets no say in what the
// right timing is or in whether a source belongs to a release.

export const MIN_LINES = 20;

/** @param {{starts:number[]}} file */
export const isUsable = (file) => file.starts.length >= MIN_LINES;
