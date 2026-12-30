import type { Metadata } from 'next';
import { Workspace } from '@/components/workspace';
import { pageTitle } from '@/lib/page-title';

export async function generateMetadata({ params }: { params: Promise<{ route?: string[] }> }): Promise<Metadata> {
  const { route = [] } = await params;
  return { title: pageTitle(`/${route.join('/')}`) };
}

export default function Page() {
  return <Workspace />;
}
