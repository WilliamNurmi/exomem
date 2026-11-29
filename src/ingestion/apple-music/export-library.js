// Executed by macOS JavaScript for Automation (osascript).
function run() {
  const library = Application('Music').libraryPlaylists[0];
  const items = library.tracks();
  const tracks = items
    .flatMap((track) => {
      const playCount = track.playedCount();
      const playedDate = track.playedDate();
      if (!playCount && !playedDate) return [];
      return [
        {
          trackId: track.persistentID(),
          title: track.name() || '',
          artist: track.artist() || null,
          album: track.album() || null,
          playCount: playCount || 0,
          lastPlayedAt: playedDate ? playedDate.toISOString() : null,
        },
      ];
    })
    .sort((a, b) => a.trackId.localeCompare(b.trackId));
  return JSON.stringify({
    format: 'apple_music_library_v1',
    libraryId: library.persistentID(),
    libraryTrackCount: items.length,
    tracks,
  });
}
