import Link from "next/link";
import type { Route } from "next";
import { prisma } from "@/server/db";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ q?: string }>;

export default async function CreatorsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  const creators = process.env.DATABASE_URL ? await prisma.creatorProfile.findMany({
    where: {
      user: { status: "ACTIVE" },
      listings: { some: { status: "ACTIVE" } },
      ...(query ? {
        OR: [
          { displayName: { contains: query, mode: "insensitive" } },
          { headline: { contains: query, mode: "insensitive" } },
          { bio: { contains: query, mode: "insensitive" } },
          { city: { contains: query, mode: "insensitive" } },
          { listings: { some: { status: "ACTIVE", OR: [
            { title: { contains: query, mode: "insensitive" } },
            { summary: { contains: query, mode: "insensitive" } }
          ] } } }
        ]
      } : {})
    },
    orderBy: [{ isVerified: "desc" }, { updatedAt: "desc" }],
    take: 48,
    select: {
      handle: true, displayName: true, headline: true, city: true,
      countryCode: true, isVerified: true,
      _count: { select: { listings: { where: { status: "ACTIVE" } } } },
      listings: { where: { status: "ACTIVE" }, select: { title: true, summary: true }, orderBy: { updatedAt: "desc" }, take: 1 }
    }
  }).catch(() => []) : [];

  return <main className="creators-page">
    <header className="tools-topbar"><Link className="wordmark" href="/">NJIRA<span>®</span></Link><span className="tools-topbar-note">PEOPLE / THE CREATIVE NETWORK</span><Link className="tools-back-link" href="/">Back to NJIRA ↗</Link></header>
    <section className="creators-hero">
      <p className="eyebrow">PEOPLE BEHIND THE WORK</p>
      <h1>Find your<br/><em>creative people.</em></h1>
      <p>Independent talent, distinct disciplines and useful skills. Find someone whose work moves your idea forward.</p>
      <span className="creators-count">{String(creators.length).padStart(2,"0")} / PROFILES SHOWN</span>
    </section>
    <section className="creator-discovery">
      <div className="discovery-heading"><div><span>THE DIRECTORY</span><h2>Start with what<br/>you need.</h2></div><p>Search by a person&apos;s name, discipline, service or location. Only active public services are included.</p></div>
      <form className="creator-search" action="/creators" method="get" role="search">
        <label htmlFor="creator-query">Search the creative network</label>
        <div><input id="creator-query" name="q" type="search" maxLength={80} placeholder="Try filmmaker, designer, Lilongwe…" defaultValue={query}/><button type="submit">Search <span aria-hidden="true">↗</span></button></div>
        {query && <Link href="/creators" className="clear-search">Clear search</Link>}
      </form>
      <div className="discovery-results-line"><span>{query ? `RESULTS FOR “${query}”` : "AVAILABLE ON NJIRA"}</span><span>UP TO 48 PROFILES</span></div>
    </section>
    <section className="creators-grid-wrap">
      {creators.length ? <div className="creators-grid">{creators.map((creator,i)=><Link className="creator-tile" href={(`/creators/${encodeURIComponent(creator.handle)}`) as Route} key={creator.handle}>
        <div className="creator-tile-index"><span>{String(i+1).padStart(2,"0")} / {creator.countryCode}</span>{creator.isVerified&&<span className="creator-verified-label">VERIFIED</span>}</div>
        <div className="creator-monogram">{creator.displayName.trim().charAt(0).toUpperCase()}</div>
        <h2>{creator.displayName}{creator.isVerified&&<span className="verified-mark" aria-label="Verified creator"> ✓</span>}</h2>
        <p className="creator-specialty">{creator.headline||"Independent creative"}{creator.city?" · "+creator.city:""}</p>
        {creator.listings[0]&&<div className="creator-featured-work"><span>FEATURED SERVICE</span><strong>{creator.listings[0].title}</strong></div>}
        <div className="creator-tile-bottom"><span>{creator._count.listings} {creator._count.listings===1?"SERVICE":"SERVICES"} AVAILABLE</span><b aria-hidden="true">↗</b></div>
      </Link>)}</div> : <div className="creators-empty">
        <span>{query?"NO MATCHES FOUND":"THE NETWORK IS TAKING SHAPE"}</span>
        <h2>{query?<>Nothing on this route<br/><em>just yet.</em></>:<>Good work deserves<br/><em>to be discovered.</em></>}</h2>
        <p>{query?"Try a broader search or remove the location and discipline to see more results.":"Public creator profiles appear here when a creator has an active, published service. Private drafts stay private. The directory will grow as creators join and publish their work."}</p>
        {query?<Link href="/creators">VIEW ALL CREATORS ↗</Link>:<Link href="/sign-up">CREATE A CREATOR PROFILE ↗</Link>}
      </div>}
    </section>
    <footer className="tools-footer"><Link className="wordmark" href="/">NJIRA<span>®</span></Link><p>CREATIVE WORK, WITH A CLEARER WAY FORWARD.</p><span>© {new Date().getFullYear()} NJIRA</span></footer>
  </main>;
}
