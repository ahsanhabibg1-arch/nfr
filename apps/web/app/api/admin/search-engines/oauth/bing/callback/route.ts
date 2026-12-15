import { handleSearchOAuthCallback } from '@/lib/search-engines/oauthCallbackHandler';

export const GET = (request: Request) => handleSearchOAuthCallback('BING_WEBMASTER', request);
