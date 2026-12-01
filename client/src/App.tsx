import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import Navbar from './components/Navbar/Navbar';
import Footer from './components/Footer/Footer';
import HomePage from './pages/HomePage';
const ServicesPage = React.lazy(() => import('./pages/ServicesPage'));
const ServiceDetailPage = React.lazy(() => import('./pages/ServiceDetailPage'));
const TeamPage = React.lazy(() => import('./pages/TeamPage'));
const FAQsPage = React.lazy(() => import('./pages/FAQsPage'));
const ContactPage = React.lazy(() => import('./pages/ContactPage'));
const TestimonialsPage = React.lazy(() => import('./pages/TestimonialsPage'));
const AppointmentPage = React.lazy(() => import('./pages/AppointmentPage'));
const AboutPage = React.lazy(() => import('./pages/AboutPage'));
const DentalTourismPage = React.lazy(() => import('./pages/DentalTourismPage'));
const TravelVisaPage = React.lazy(() => import('./pages/TravelVisaPage'));
const PatientResourcesPage = React.lazy(() => import('./pages/PatientResourcesPage'));
const AdminLoginPage = React.lazy(() => import('./pages/admin/AdminLoginPage'));
const AdminDashboard = React.lazy(() => import('./pages/admin/AdminDashboard'));
const AdminAppointments = React.lazy(() => import('./pages/admin/AdminAppointments'));
const AdminDoctors = React.lazy(() => import('./pages/admin/AdminDoctors'));
const AdminServices = React.lazy(() => import('./pages/admin/AdminServices'));
const AdminTestimonials = React.lazy(() => import('./pages/admin/AdminTestimonials'));
const AdminFAQs = React.lazy(() => import('./pages/admin/AdminFAQs'));
const AdminFeedback = React.lazy(() => import('./pages/admin/AdminFeedback'));
const NotFoundPage = React.lazy(() => import('./pages/NotFoundPage'));
const PrivacyPolicyPage = React.lazy(() => import('./pages/LegalPage').then((m) => ({ default: m.PrivacyPolicyPage })));
const TermsPage = React.lazy(() => import('./pages/LegalPage').then((m) => ({ default: m.TermsPage })));
import { hasValidSession } from './utils/auth';
import { ArrowUp } from 'lucide-react';
import WhatsAppIcon from './components/icons/WhatsAppIcon';
import InstagramIcon from './components/icons/InstagramIcon';
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';

/* ── Per-page document titles ─────────────────────── */
const SITE_NAME = 'Kayal Dental Tourism';
const PAGE_TITLES: Record<string, string> = {
  '/': `${SITE_NAME} | Trusted Dental Clinic in Coimbatore`,
  '/about': `About Us | ${SITE_NAME}`,
  '/services': `Dental Treatments | ${SITE_NAME}`,
  '/dental-tourism': `Dental Tourism in India | ${SITE_NAME}`,
  '/travel-visa': `Travel & Medical Visa | ${SITE_NAME}`,
  '/patient-resources': `Patient Resources | ${SITE_NAME}`,
  '/team': `Our Doctors | ${SITE_NAME}`,
  '/faqs': `FAQs | ${SITE_NAME}`,
  '/contact': `Contact Us | ${SITE_NAME}`,
  '/testimonials': `Patient Testimonials | ${SITE_NAME}`,
  '/online-consultation': `Free Online Consultation | ${SITE_NAME}`,
  '/book-appointment': `Book an Appointment | ${SITE_NAME}`,
  '/admin/login': `Admin Login | ${SITE_NAME}`,
  '/privacy-policy': `Privacy Policy | ${SITE_NAME}`,
  '/terms': `Terms of Service | ${SITE_NAME}`,
};

const titleFor = (pathname: string): string => {
  if (PAGE_TITLES[pathname]) return PAGE_TITLES[pathname];
  if (pathname.startsWith('/services/')) {
    const name = pathname.split('/')[2]?.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    return `${name} | ${SITE_NAME}`;
  }
  if (pathname.startsWith('/admin')) return `Admin | ${SITE_NAME}`;
  return SITE_NAME;
};

/* ── Scroll To Top & Section Anchors On Navigation ───── */
const ScrollToTop: React.FC = () => {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    document.title = titleFor(pathname);
  }, [pathname]);

  useEffect(() => {
    if (hash) {
      const id = hash.replace('#', '');
      const scrollToTarget = () => {
        const element = document.getElementById(id);
        if (element) {
          element.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return true;
        }
        return false;
      };

      if (!scrollToTarget()) {
        const t1 = setTimeout(scrollToTarget, 80);
        const t2 = setTimeout(scrollToTarget, 250);
        const t3 = setTimeout(scrollToTarget, 550);
        return () => {
          clearTimeout(t1);
          clearTimeout(t2);
          clearTimeout(t3);
        };
      }
    } else {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
  }, [pathname, hash]);

  return null;
};

/* ── Public Layout ────────────────────────────────── */
const PublicLayout: React.FC = () => {
  const [showScrollTop, setShowScrollTop] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setShowScrollTop(window.scrollY > 350);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  return (
    <>
      <Navbar />
      <React.Suspense fallback={<div style={{ minHeight: "70vh" }} aria-busy="true" />}>
        <Outlet />
      </React.Suspense>
      <Footer />

      {/* ── Floating Action Buttons (Scroll-to-top, Instagram, WhatsApp) ── */}
      <div className="floating-actions-container">
        {/* Scroll To Top Button */}
        {showScrollTop && (
          <button
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            aria-label="Scroll to top"
            className="floating-action-btn floating-scroll-top"
          >
            <ArrowUp size={24} color="#ffffff" strokeWidth={2.5} />
          </button>
        )}

        {/* Instagram Button */}
        <a
          href="https://www.instagram.com/kayal_dentalcare/"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Follow us on Instagram"
          className="floating-action-btn floating-instagram"
        >
          <InstagramIcon size={26} color="#ffffff" />
        </a>

        {/* WhatsApp Button */}
        <a
          href="https://wa.me/919361196419?text=Hello%20Kayal%20Dental%20Care"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Chat on WhatsApp"
          className="floating-action-btn floating-whatsapp"
        >
          <WhatsAppIcon size={28} color="#ffffff" />
        </a>
      </div>
    </>
  );
};

/* ── Protected Admin Route ────────────────────────── */
const RequireAuth: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  if (!hasValidSession()) return <Navigate to="/admin/login" replace />;
  return <>{children}</>;
};

const App: React.FC = () => {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 4000,
          style: {
            borderRadius: '12px',
            fontFamily: 'Inter, sans-serif',
            fontSize: '0.875rem',
          },
        }}
      />
      <React.Suspense fallback={<div style={{ minHeight: "60vh" }} aria-busy="true" />}>
      <Routes>
        {/* Public Routes */}
        <Route element={<PublicLayout />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/about" element={<AboutPage />} />
          <Route path="/services" element={<ServicesPage />} />
          <Route path="/services/:slug" element={<ServiceDetailPage />} />
          <Route path="/dental-tourism" element={<DentalTourismPage />} />
          <Route path="/travel-visa" element={<TravelVisaPage />} />
          <Route path="/patient-resources" element={<PatientResourcesPage />} />
          <Route path="/team" element={<TeamPage />} />
          <Route path="/team/:id" element={<TeamPage />} />
          <Route path="/faqs" element={<FAQsPage />} />
          <Route path="/contact" element={<ContactPage />} />
          <Route path="/testimonials" element={<TestimonialsPage />} />
          <Route path="/online-consultation" element={<AppointmentPage />} />
          <Route path="/book-appointment" element={<AppointmentPage />} />
          <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          {/* Legacy / common alias URLs */}
          <Route path="/appointment" element={<Navigate to="/book-appointment" replace />} />
          <Route path="/home" element={<Navigate to="/" replace />} />
          {/* 404 — keeps the site header/footer so visitors can navigate on */}
          <Route path="*" element={<NotFoundPage />} />
        </Route>

        {/* Admin Routes */}
        <Route path="/admin/login" element={<AdminLoginPage />} />
        <Route path="/admin" element={<Navigate to="/admin/dashboard" replace />} />
        <Route path="/admin/dashboard" element={<RequireAuth><AdminDashboard /></RequireAuth>} />
        <Route path="/admin/appointments" element={<RequireAuth><AdminAppointments /></RequireAuth>} />
        <Route path="/admin/doctors" element={<RequireAuth><AdminDoctors /></RequireAuth>} />
        <Route path="/admin/services" element={<RequireAuth><AdminServices /></RequireAuth>} />
        <Route path="/admin/testimonials" element={<RequireAuth><AdminTestimonials /></RequireAuth>} />
        <Route path="/admin/faqs" element={<RequireAuth><AdminFAQs /></RequireAuth>} />
        <Route path="/admin/feedback" element={<RequireAuth><AdminFeedback /></RequireAuth>} />
        <Route path="/admin/*" element={<Navigate to="/admin/dashboard" replace />} />
      </Routes>
      </React.Suspense>
    </BrowserRouter>
  );
};

export default App;
