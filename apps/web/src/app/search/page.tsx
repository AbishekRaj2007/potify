import { SearchView } from '@/components/SearchView';

export const metadata = { title: 'Search' };

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const { q } = await searchParams;
  return <SearchView query={(Array.isArray(q) ? q[0] : q) ?? ''} />;
}
