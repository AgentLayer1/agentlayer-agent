const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;

/** A link to YouTube, the one site `media_fetch` reads. */
export const isYouTubeLink = (url: string): boolean => YOUTUBE_HOSTS.test(URL.parse(url)?.hostname ?? '');
