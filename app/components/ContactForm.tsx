"use client";

import { useState, useEffect } from "react";
import { Button } from "./ui/Button";
import { Info } from "lucide-react";
import { ConfirmDialog } from "./ui/ConfirmDialog";

import { useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { useToast } from "../context/ToastContext";

export const ContactForm = () => {
  const { showToast } = useToast();
  const { data: session } = useSession();
  const [loading, setLoading] = useState(false);
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  
  const searchParams = useSearchParams();
  const initialSubject = searchParams?.get("subject") || "";

  const [formData, setFormData] = useState({
    firstName: "",
    lastName: "",
    email: "",
    subject: initialSubject,
    message: "",
  });

  // Auto-fill logged in user info
  useEffect(() => {
    if (session?.user) {
      const user = session.user as any;
      const nameParts = (user.name || "").split(" ");
      setFormData(prev => ({
        ...prev,
        firstName: prev.firstName || nameParts[0] || "",
        lastName: prev.lastName || nameParts.slice(1).join(" ") || "",
        email: prev.email || user.email || "",
      }));
    }
  }, [session]);

  const handleChange = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });

      if (res.ok) {
        if (formData.subject === "writer_access") {
          setShowSuccessModal(true);
        } else {
          showToast("Message sent successfully!", "success");
        }
        setFormData({
          firstName: "",
          lastName: "",
          email: "",
          subject: "",
          message: "",
        });
      } else {
        showToast("Failed to send message. Please try again.", "error");
      }
    } catch (error) {
      showToast("Something went wrong.", "error");
    } finally {
      setLoading(false);
    }
  };

  const inputClasses =
    "w-full bg-[#1A1A1A] light:bg-background border border-white/10 light:border-border rounded-lg px-4 py-2.5 text-white light:text-foreground placeholder:text-zinc-500 light:placeholder:text-muted focus:outline-none focus:border-accent/50 transition-colors";

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col md:flex-row gap-4">
        <div className="flex-1">
          <label
            htmlFor="firstName"
            className="block text-sm font-medium text-zinc-400 light:text-muted mb-1.5"
          >
            First Name
          </label>
          <input
            type="text"
            id="firstName"
            name="firstName"
            value={formData.firstName}
            onChange={handleChange}
            placeholder="John"
            className={inputClasses}
            required
          />
        </div>
        <div className="flex-1">
          <label
            htmlFor="lastName"
            className="block text-sm font-medium text-zinc-400 light:text-muted mb-1.5"
          >
            Last Name
          </label>
          <input
            type="text"
            id="lastName"
            name="lastName"
            value={formData.lastName}
            onChange={handleChange}
            placeholder="Doe"
            className={inputClasses}
            required
          />
        </div>
      </div>

      <div>
        <label
          htmlFor="email"
          className="block text-sm font-medium text-zinc-400 mb-1.5"
        >
          Email
        </label>
        <input
          type="email"
          id="email"
          name="email"
          value={formData.email}
          onChange={handleChange}
          placeholder="john@example.com"
          className={inputClasses}
          required
        />
      </div>

      <div>
        <label
          htmlFor="subject"
          className="block text-sm font-medium text-zinc-400 mb-1.5"
        >
          Subject
        </label>
        <select
          id="subject"
          name="subject"
          value={formData.subject}
          onChange={handleChange} // Select element also uses the same change handler signature
          className={`${inputClasses} appearance-none`}
          required
        >
          <option value="" disabled>
            Select a subject
          </option>
          <option value="general">General Inquiry</option>
          <option value="support">Technical Support</option>
          <option value="collaboration">Collaboration</option>
          <option value="writer_access">Request Writer Access</option>
          <option value="feedback">Feedback</option>
        </select>
      </div>

      <div>
        <label
          htmlFor="message"
          className="block text-sm font-medium text-zinc-400 mb-1.5"
        >
          Message
        </label>
        <textarea
          id="message"
          name="message"
          value={formData.message}
          onChange={handleChange}
          rows={4}
          placeholder={formData.subject === "writer_access" ? "Please tell us a bit about yourself, your background in CS/Tech, and what topics you are interested in writing about for CSWITHBS..." : "How can we help you?"}
          className={`${inputClasses} resize-none`}
          required
        />
      </div>

      <Button
        variant="primary"
        size="lg"
        className="mt-2 w-full md:w-auto"
        disabled={loading}
      >
        {loading ? "Submitting..." : formData.subject === "writer_access" ? "Submit Application" : "Raise a Ticket"}
      </Button>

      <ConfirmDialog
        isOpen={showSuccessModal}
        onClose={() => setShowSuccessModal(false)}
        onConfirm={() => {
          setShowSuccessModal(false);
          window.location.href = "/blog";
        }}
        title="Application Submitted!"
        description="We've received your request to become a writer. Please ensure your profile is complete and up-to-date. We will notify you via the notification bell once your application is reviewed."
        variant="info"
        confirmText="Go to Blog"
        cancelText="Close"
      />
    </form>
  );
};
