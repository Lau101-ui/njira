import Link from "next/link";
import type { Route } from "next";

const pathways = [
  {
    title: "Find the right people",
    description: "Meet photographers, filmmakers, designers, developers and independent specialists doing thoughtful work.",
    href: "/creators",
    action: "Explore the creative community",
    className: "route-people",
  },
  {
    title: "Get the tools to make it",
    description: "Find the software, AI services and digital infrastructure that support the work behind the work.",
    href: "/tools",
    action: "Explore the tools directory",
    className: "route-tools",
  },
  {
    title: "Take an idea further",
    description: "Move from a clear brief to the right collaborator, a considered proposal and work delivered with confidence.",
    href: "/sign-up",
    action: "Start a project",
    className: "route-projects",
  },
];

export default function HomePage() {
  return (
    <main className="home-v2">
      <header className="home-nav">
        <Link className="home-brand" href="/" aria-label="NJIRA home">njira<span>®</span></Link>
        <p className="home-origin">An independent creative network<br />Rooted in Malawi. Connected everywhere.</p>
        <nav aria-label="Main navigation">
          <Link href="/creators">People</Link>
          <Link href="/projects">Projects</Link>
          <Link href="/tools">Tools</Link>
          <Link href="/login">Sign in</Link>
          <Link className="home-join" href="/sign-up">Create an account</Link>
        </nav>
      </header>

      <section className="home-opening">
        <div className="opening-copy">
          <p className="opening-kicker">For the people who make things happen</p>
          <h1>Good work<br />needs a <span>way.</span></h1>
          <p className="opening-description">NJIRA brings creative people, useful tools and new opportunities into one connected place — making it easier to find your people and move your work forward.</p>
          <div className="opening-links">
            <Link className="opening-primary" href="/creators">Meet the creative community <span aria-hidden="true">↗</span></Link>
            <Link className="opening-secondary" href="/tools">Find your tools</Link>
          </div>
        </div>
        <div className="opening-composition" aria-label="Abstract illustration of connected creative paths">
          <div className="composition-field">
            <div className="field-contour contour-a" />
            <div className="field-contour contour-b" />
            <div className="field-contour contour-c" />
            <div className="field-spine" />
            <div className="field-disc"><span>n</span></div>
            <div className="field-caption">A network in motion</div>
            <div className="field-coordinate">13° 57′ S<br />33° 47′ E</div>
          </div>
          <p className="composition-note">Different disciplines.<br />A shared direction.</p>
        </div>
        <div className="opening-bottom"><span>Creative work, with fewer barriers.</span><span>Malawi / Africa / The world</span></div>
      </section>

      <section className="home-intro">
        <p className="intro-side">The NJIRA idea</p>
        <div className="intro-main">
          <h2>Talent is everywhere.<br /><em>Access should be, too.</em></h2>
          <p>Finding clients, choosing the right tools and building reliable working relationships can be harder than the creative work itself. NJIRA is being built to bring those pieces closer together — starting here in Malawi.</p>
        </div>
      </section>

      <section className="home-pathways" aria-labelledby="pathways-title">
        <div className="pathways-heading">
          <p>What comes together here</p>
          <h2 id="pathways-title">A better route<br />from idea to outcome.</h2>
        </div>
        <div className="pathway-stack">
          {pathways.map((item) => (
            <article className={`home-pathway ${item.className}`} key={item.title}>
              <div className="pathway-mark" aria-hidden="true"><span /></div>
              <div className="pathway-copy">
                <h3>{item.title}</h3>
                <p>{item.description}</p>
              </div>
              <Link href={item.href as Route} className="pathway-link">{item.action}<span aria-hidden="true">↗</span></Link>
            </article>
          ))}
        </div>
      </section>

      <section className="home-closing">
        <p>For independent minds and ambitious businesses</p>
        <h2>Make room<br />for what’s next.</h2>
        <Link href="/sign-up">Find your way with NJIRA <span aria-hidden="true">↗</span></Link>
      </section>

      <footer className="home-footer">
        <Link className="home-brand" href="/">njira<span>®</span></Link>
        <p>Building a more connected creative economy.</p>
        <span>© {new Date().getFullYear()} NJIRA</span>
      </footer>
    </main>
  );
}
