import { handleSearchOAuthCallback } from '@/lib/search-engines/oauthCallbackHandler';

export const GET = (request: Request) => handleSearchOAuthCallback('GOOGLE_SEARCH_CONSOLE', request);
