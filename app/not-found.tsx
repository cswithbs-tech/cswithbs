import { Header } from "./components/Header";
import { Footer } from "./components/Footer";
import { NotFoundExperience } from "./components/NotFoundExperience";

export default function NotFound() {
  return (
    <>
      <Header />
      <main className="flex-1">
        <NotFoundExperience />
      </main>
      <Footer />
    </>
  );
}
