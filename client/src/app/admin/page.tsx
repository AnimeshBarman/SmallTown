"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useState, useSyncExternalStore } from "react";
import { isAxiosError } from "axios";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Building2, Loader2, MessageSquareText, Search, ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { getAuthSnapshot, getServerAuthSnapshot, subscribeToAuth } from "@/lib/auth-state";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const PropertyMap = dynamic(() => import("@/components/PropertyMap"), { ssr: false });
const PAGE_SIZE = 24;
const DEFAULT_CITY_CENTER: [number, number] = [26.323, 89.451];

type ListingType = "room" | "pg" | "flat";
type ListingStatus = "active" | "booked" | "removed" | "all";
type Profile = { role: string };
type AdminCity = {
  id: string;
  name: string;
  state: string | null;
  is_active: boolean;
  center_latitude: number | null;
  center_longitude: number | null;
};
type ModerationAction = {
  status: "active" | "removed";
  reason: string | null;
  admin_email: string | null;
  created_at: string;
};
type AdminListing = {
  id: string;
  title: string;
  area: string | null;
  address: string | null;
  city: string | null;
  description: string | null;
  type: ListingType;
  price: number;
  image_urls: string[];
  owner_id: string;
  owner_name: string | null;
  owner_email: string;
  contact_phone: string | null;
  status: string;
  view_count: number;
  created_at: string;
  moderation_reason: string | null;
  moderated_at: string | null;
};
type AdminListingPage = { items: AdminListing[]; total: number; limit: number; offset: number };
type ListingDeletionNotice = {
  id: string;
  property_id: string;
  property_title: string;
  city: string | null;
  owner_email: string;
  admin_email: string;
  reason: string;
  deleted_at: string;
  moderation_history: ModerationAction[];
};
type BookedListingHistory = {
  id: string;
  owner_name: string;
  status: "booked";
  listed_at: string;
  booked_at: string;
  removed_at: string;
};
type AdminFeedback = {
  id: string;
  category: "bug" | "idea" | "general";
  message: string;
  email: string | null;
  created_at: string;
};

function getErrorMessage(error: unknown) {
  if (isAxiosError<{ detail?: string }>(error)) {
    return error.response?.data?.detail || error.message;
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}

export default function AdminPage() {
  const queryClient = useQueryClient();
  const signedIn = useSyncExternalStore(subscribeToAuth, getAuthSnapshot, getServerAuthSnapshot);
  const [city, setCity] = useState("all");
  const [type, setType] = useState<"all" | ListingType>("all");
  const [statusFilter, setStatusFilter] = useState<ListingStatus>("all");
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [removalId, setRemovalId] = useState<string | null>(null);
  const [removalReason, setRemovalReason] = useState("");
  const [deletionId, setDeletionId] = useState<string | null>(null);
  const [deletionReason, setDeletionReason] = useState("");
  const [deletionConfirmation, setDeletionConfirmation] = useState("");
  const [showDeletionHistory, setShowDeletionHistory] = useState(false);
  const [showBookedHistory, setShowBookedHistory] = useState(false);
  const [showCityManagement, setShowCityManagement] = useState(false);
  const [cityName, setCityName] = useState("");
  const [cityState, setCityState] = useState("");
  const [cityCenter, setCityCenter] = useState<[number, number] | null>(null);
  const [historyListingId, setHistoryListingId] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState("");

  const profileQuery = useQuery<Profile>({
    queryKey: ["profile"],
    enabled: signedIn,
    queryFn: async () => (await api.get<Profile>("/auth/me")).data,
  });
  const citiesQuery = useQuery<string[]>({
    queryKey: ["admin", "cities"],
    enabled: signedIn && profileQuery.data?.role === "admin",
    queryFn: async () => (await api.get<string[]>("/moderation/cities")).data,
    staleTime: 5 * 60 * 1000,
  });
  const cityRegistryQuery = useQuery<AdminCity[]>({
    queryKey: ["cities"],
    enabled: showCityManagement && signedIn && profileQuery.data?.role === "admin",
    queryFn: async () => (await api.get<AdminCity[]>("/properties/cities")).data,
    staleTime: 5 * 60 * 1000,
  });
  const listingsQuery = useQuery<AdminListingPage>({
    queryKey: ["admin", "properties", city, type, statusFilter, search, offset],
    enabled: signedIn && profileQuery.data?.role === "admin",
    queryFn: async () => (
      await api.get<AdminListingPage>("/moderation/properties", {
        params: {
          city: city === "all" ? undefined : city,
          type: type === "all" ? undefined : type,
          status: statusFilter,
          search: search || undefined,
          limit: PAGE_SIZE,
          offset,
        },
      })
    ).data,
    staleTime: 15 * 1000,
  });
  const historyQuery = useQuery<ModerationAction[]>({
    queryKey: ["admin", "property-history", historyListingId],
    enabled: Boolean(historyListingId) && signedIn && profileQuery.data?.role === "admin",
    queryFn: async () => (
      await api.get<ModerationAction[]>(`/moderation/properties/${historyListingId}/history`)
    ).data,
  });
  const deletionHistoryQuery = useQuery<ListingDeletionNotice[]>({
    queryKey: ["admin", "deletions"],
    enabled: showDeletionHistory && signedIn && profileQuery.data?.role === "admin",
    queryFn: async () => (await api.get<ListingDeletionNotice[]>("/moderation/deletions")).data,
  });
  const bookedHistoryQuery = useQuery<BookedListingHistory[]>({
    queryKey: ["admin", "booked-history"],
    enabled: showBookedHistory && signedIn && profileQuery.data?.role === "admin",
    queryFn: async () => (await api.get<BookedListingHistory[]>("/moderation/booked-history")).data,
  });
  const feedbackQuery = useQuery<AdminFeedback[]>({
    queryKey: ["admin", "feedback"],
    enabled: signedIn && profileQuery.data?.role === "admin",
    queryFn: async () => (await api.get<AdminFeedback[]>("/feedback", { params: { limit: 50 } })).data,
    staleTime: 30 * 1000,
  });

  const moderationMutation = useMutation({
    mutationFn: async (action: { id: string; status: "active" | "removed"; reason?: string }) =>
      api.patch(`/moderation/properties/${action.id}`, {
        status: action.status,
        reason: action.reason,
      }),
    onMutate: () => setSuccessMessage(""),
    onSuccess: async (_data, action) => {
      setRemovalId(null);
      setRemovalReason("");
      setOffset(0);
      setStatusFilter(action.status);
      setSuccessMessage(
        action.status === "removed"
          ? "Listing restricted and moved to Restricted listings."
          : "Listing restored and moved to Public listings.",
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin", "properties"] }),
        queryClient.invalidateQueries({ queryKey: ["properties"] }),
        queryClient.invalidateQueries({ queryKey: ["moderation", "reports"] }),
      ]);
    },
  });
  const deletionMutation = useMutation({
    mutationFn: async (deletion: { id: string; reason: string }) =>
      api.delete<ListingDeletionNotice>(`/moderation/properties/${deletion.id}`, {
        data: { reason: deletion.reason },
      }),
    onMutate: () => setSuccessMessage(""),
    onSuccess: async () => {
      setDeletionId(null);
      setDeletionReason("");
      setDeletionConfirmation("");
      if (offset > 0 && listingsQuery.data?.items.length === 1) {
        setOffset((value) => Math.max(0, value - PAGE_SIZE));
      }
      setSuccessMessage("Listing permanently deleted. The owner can see the reason in their account.");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin", "properties"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "deletions"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "booked-history"] }),
        queryClient.invalidateQueries({ queryKey: ["properties"] }),
      ]);
    },
  });
  const cityMutation = useMutation({
    mutationFn: async (city: {
      name: string;
      state: string;
      center_latitude: number;
      center_longitude: number;
    }) => api.post<AdminCity>("/moderation/cities", city),
    onMutate: () => setSuccessMessage(""),
    onSuccess: async () => {
      setCityName("");
      setCityState("");
      setCityCenter(null);
      setSuccessMessage("City added and made available to users.");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["cities"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "cities"] }),
      ]);
    },
  });

  if (!signedIn) {
    return (
      <main className="flex-1 bg-[#faf9f6] px-4 py-12 dark:bg-stone-900">
        <section className="mx-auto max-w-xl rounded-3xl border border-stone-200 bg-white p-7 text-center dark:border-stone-700 dark:bg-stone-950">
          <h1 className="text-2xl font-semibold">Sign in required</h1>
          <p className="mt-2 text-stone-600 dark:text-stone-300">Sign in with an administrator account to open the admin panel.</p>
          <Link className="mt-5 inline-flex rounded-full bg-emerald-700 px-5 py-2.5 font-semibold text-white" href="/login?next=%2Fadmin">
            Sign in
          </Link>
        </section>
      </main>
    );
  }

  if (profileQuery.isLoading) {
    return (
      <main className="flex-1 bg-[#faf9f6] px-4 py-12 dark:bg-stone-900">
        <div aria-label="Checking administrator access" className="mx-auto h-40 max-w-4xl animate-pulse rounded-3xl bg-stone-200 dark:bg-stone-800" />
      </main>
    );
  }

  if (profileQuery.isError) {
    return (
      <main className="flex-1 bg-[#faf9f6] px-4 py-12 dark:bg-stone-900">
        <p role="alert" className="mx-auto max-w-4xl rounded-2xl bg-red-50 p-5 text-red-800">
          Couldn&apos;t verify administrator access: {getErrorMessage(profileQuery.error)}
        </p>
      </main>
    );
  }

  if (profileQuery.data?.role !== "admin") {
    return (
      <main className="flex-1 bg-[#faf9f6] px-4 py-12 dark:bg-stone-900">
        <section className="mx-auto max-w-xl rounded-3xl border border-stone-200 bg-white p-7 text-center dark:border-stone-700 dark:bg-stone-950">
          <ShieldCheck className="mx-auto text-emerald-700 dark:text-emerald-300" size={30} />
          <h1 className="mt-4 text-2xl font-semibold">Administrator access only</h1>
          <p className="mt-2 text-stone-600 dark:text-stone-300">This panel is only available to SmallTown administrators.</p>
          <Link href="/account" className="mt-5 inline-flex rounded-full border border-stone-300 px-5 py-2.5 font-semibold dark:border-stone-600">
            Back to account
          </Link>
        </section>
      </main>
    );
  }

  return (
    <main className="flex-1 bg-[#faf9f6] px-4 py-8 text-stone-900 dark:bg-stone-900 dark:text-stone-100 sm:px-6 sm:py-12">
      <div className="mx-auto max-w-6xl">
        <Link href="/account" className="inline-flex items-center gap-2 text-sm font-medium text-emerald-800 dark:text-emerald-300">
          <ArrowLeft size={16} /> Back to account
        </Link>
        <header className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.14em] text-emerald-800 dark:text-emerald-300">
              <ShieldCheck size={17} /> SmallTown administration
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Admin panel</h1>
            <p className="mt-2 text-stone-600 dark:text-stone-300">Review listings, respond to reports and keep the marketplace trustworthy.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/admin/reports"
              className="inline-flex h-10 items-center justify-center rounded-full border border-emerald-700 px-4 text-sm font-semibold text-emerald-800 transition hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950"
            >
              View listing reports
            </Link>
            <Button
              type="button"
              variant="outline"
              className="h-10 rounded-full"
              aria-expanded={showDeletionHistory}
              onClick={() => setShowDeletionHistory((open) => !open)}
            >
              {showDeletionHistory ? "Hide deletion history" : "Deletion history"}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10 rounded-full"
              aria-expanded={showBookedHistory}
              onClick={() => setShowBookedHistory((open) => !open)}
            >
              {showBookedHistory ? "Hide booked history" : "Booked history"}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10 rounded-full"
              aria-expanded={showCityManagement}
              aria-controls="city-management"
              onClick={() => setShowCityManagement((open) => !open)}
            >
              {showCityManagement ? "Hide city manager" : "Manage cities"}
            </Button>
          </div>
        </header>

        {showCityManagement && (
          <Card
            id="city-management"
            className="mt-7 rounded-3xl border-stone-200 bg-white p-5 shadow-sm dark:border-stone-700 dark:bg-stone-950 sm:p-6"
          >
            <div className="grid gap-8 lg:grid-cols-[minmax(0,1.5fr)_minmax(16rem,1fr)]">
              <div>
                <h2 className="text-xl font-semibold">Add a city</h2>
                <p className="mt-1 text-sm text-stone-600 dark:text-stone-300">
                  New cities become active immediately. Click the map to set the city center.
                </p>
                <form
                  className="mt-5 space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!cityCenter) return;
                    cityMutation.mutate({
                      name: cityName.trim(),
                      state: cityState.trim(),
                      center_latitude: cityCenter[0],
                      center_longitude: cityCenter[1],
                    });
                  }}
                >
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="space-y-1 text-sm font-medium">
                      City name
                      <Input
                        value={cityName}
                        onChange={(event) => setCityName(event.target.value)}
                        minLength={2}
                        maxLength={100}
                        required
                        className="h-10"
                      />
                    </label>
                    <label className="space-y-1 text-sm font-medium">
                      State
                      <Input
                        value={cityState}
                        onChange={(event) => setCityState(event.target.value)}
                        minLength={2}
                        maxLength={100}
                        required
                        className="h-10"
                      />
                    </label>
                  </div>
                  <div>
                    <p className="mb-2 text-sm font-medium">City center</p>
                    <PropertyMap
                      properties={[]}
                      center={cityCenter ?? DEFAULT_CITY_CENTER}
                      selectable
                      selectedLocation={cityCenter}
                      onLocationSelect={setCityCenter}
                      className="h-64"
                    />
                    <p className="mt-2 text-sm text-stone-600 dark:text-stone-300" aria-live="polite">
                      {cityCenter
                        ? `Selected: ${cityCenter[0].toFixed(5)}, ${cityCenter[1].toFixed(5)}`
                        : "Click the map to place the city-center pin."}
                    </p>
                  </div>
                  {cityMutation.isError && (
                    <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">
                      Couldn&apos;t add the city: {getErrorMessage(cityMutation.error)}
                    </p>
                  )}
                  <Button
                    type="submit"
                    disabled={cityMutation.isPending || cityCenter === null}
                    className="rounded-xl bg-emerald-700 text-white hover:bg-emerald-800"
                  >
                    {cityMutation.isPending ? "Adding city..." : "Add city"}
                  </Button>
                </form>
              </div>
              <aside>
                <h3 className="text-lg font-semibold">Active cities</h3>
                {cityRegistryQuery.isLoading && (
                  <p className="mt-3 text-sm text-stone-600 dark:text-stone-300">Loading cities...</p>
                )}
                {cityRegistryQuery.isError && (
                  <p role="alert" className="mt-3 text-sm text-red-700">
                    Couldn&apos;t load the city list: {getErrorMessage(cityRegistryQuery.error)}
                  </p>
                )}
                {cityRegistryQuery.data && (
                  cityRegistryQuery.data.length > 0 ? (
                    <ul className="mt-3 space-y-2">
                      {cityRegistryQuery.data.map((activeCity) => (
                        <li
                          key={activeCity.id}
                          className="rounded-xl border border-stone-200 px-3 py-2 text-sm dark:border-stone-700"
                        >
                          <span className="font-medium">{activeCity.name}</span>
                          {activeCity.state && <span className="text-stone-600 dark:text-stone-300">, {activeCity.state}</span>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-3 text-sm text-stone-600 dark:text-stone-300">No active cities found.</p>
                  )
                )}
              </aside>
            </div>
          </Card>
        )}

        <Card className="mt-7 rounded-3xl border-stone-200 bg-white p-4 shadow-sm dark:border-stone-700 dark:bg-stone-950 sm:p-5">
          <form
            className="grid gap-3 md:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              setOffset(0);
              setSearch(searchDraft.trim());
            }}
          >
            <div className="relative">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-500" />
              <Input
                value={searchDraft}
                onChange={(event) => setSearchDraft(event.target.value)}
                maxLength={100}
                placeholder="Search title, area, owner"
                aria-label="Search listings"
                className="h-10 pl-9"
              />
            </div>
            <select
              aria-label="Filter by city"
              value={city}
              onChange={(event) => {
                setCity(event.target.value);
                setOffset(0);
              }}
              className="h-10 rounded-xl border border-stone-300 bg-white px-3 text-sm dark:border-stone-700 dark:bg-stone-900"
            >
              <option value="all">All cities</option>
              {(citiesQuery.data ?? []).map((availableCity) => (
                <option key={availableCity} value={availableCity}>{availableCity}</option>
              ))}
            </select>
            <select
              aria-label="Filter by property type"
              value={type}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "all" || value === "room" || value === "pg" || value === "flat") {
                  setType(value);
                  setOffset(0);
                }
              }}
              className="h-10 rounded-xl border border-stone-300 bg-white px-3 text-sm dark:border-stone-700 dark:bg-stone-900"
            >
              <option value="all">All property types</option>
              <option value="room">Room</option>
              <option value="pg">PG</option>
              <option value="flat">Flat</option>
            </select>
            <select
              aria-label="Filter by listing status"
              value={statusFilter}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "all" || value === "active" || value === "booked" || value === "removed") {
                  setStatusFilter(value);
                  setOffset(0);
                }
              }}
              className="h-10 rounded-xl border border-stone-300 bg-white px-3 text-sm dark:border-stone-700 dark:bg-stone-900"
            >
              <option value="all">All statuses</option>
              <option value="active">Public</option>
              <option value="booked">Booked</option>
              <option value="removed">Restricted</option>
            </select>
            <Button type="submit" className="h-10 rounded-xl bg-emerald-700 text-white hover:bg-emerald-800">
              Search
            </Button>
          </form>
        </Card>

        {successMessage && (
          <p role="status" aria-live="polite" className="mt-5 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
            {successMessage}
          </p>
        )}
        {moderationMutation.isError && (
          <p role="alert" className="mt-5 rounded-xl bg-red-50 p-3 text-sm text-red-800">
            Couldn&apos;t update the listing: {getErrorMessage(moderationMutation.error)}
          </p>
        )}
        {deletionMutation.isError && (
          <p role="alert" className="mt-5 rounded-xl bg-red-50 p-3 text-sm text-red-800">
            Couldn&apos;t permanently delete the listing: {getErrorMessage(deletionMutation.error)}
          </p>
        )}

        <section aria-labelledby="feedback-heading" className="mt-6 rounded-3xl border border-stone-200 bg-white p-5 shadow-sm dark:border-stone-700 dark:bg-stone-950 sm:p-6">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-full bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
              <MessageSquareText size={18} />
            </span>
            <div>
              <h2 id="feedback-heading" className="font-semibold">Recent app feedback</h2>
              <p className="text-sm text-stone-500">The latest feedback submitted by users</p>
            </div>
          </div>
          {feedbackQuery.isLoading ? (
            <p role="status" className="mt-4 text-sm text-stone-500">Loading feedback…</p>
          ) : feedbackQuery.isError ? (
            <p role="alert" className="mt-4 text-sm text-red-700">
              Couldn&apos;t load feedback: {getErrorMessage(feedbackQuery.error)}{" "}
              <button type="button" className="font-semibold underline" onClick={() => void feedbackQuery.refetch()}>Try again</button>
            </p>
          ) : feedbackQuery.data?.length ? (
            <ul className="mt-4 divide-y divide-stone-200 dark:divide-stone-800">
              {feedbackQuery.data.map((feedback) => (
                <li key={feedback.id} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs font-semibold capitalize text-stone-700 dark:bg-stone-800 dark:text-stone-200">
                      {feedback.category === "bug" ? "Issue" : feedback.category === "idea" ? "Feature idea" : "General"}
                    </span>
                    <time className="text-xs text-stone-500" dateTime={feedback.created_at}>
                      {new Date(feedback.created_at).toLocaleString()}
                    </time>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-stone-800 dark:text-stone-200">{feedback.message}</p>
                  {feedback.email && (
                    <a href={`mailto:${feedback.email}`} className="mt-2 inline-block text-sm font-medium text-emerald-800 underline dark:text-emerald-300">
                      Reply to {feedback.email}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 text-sm text-stone-500">No feedback has been submitted yet.</p>
          )}
        </section>

        {showDeletionHistory && (
          <section aria-label="Permanently deleted listings" className="mt-5 rounded-2xl border border-stone-200 bg-white p-4 dark:border-stone-700 dark:bg-stone-950">
            <h2 className="font-semibold">Permanently deleted listings</h2>
            {deletionHistoryQuery.isLoading ? (
              <p role="status" className="mt-3 text-sm text-stone-500">Loading deletion history…</p>
            ) : deletionHistoryQuery.isError ? (
              <p role="alert" className="mt-3 text-sm text-red-700">
                Couldn&apos;t load deletion history: {getErrorMessage(deletionHistoryQuery.error)}{" "}
                <button type="button" className="font-semibold underline" onClick={() => void deletionHistoryQuery.refetch()}>Retry</button>
              </p>
            ) : deletionHistoryQuery.data?.length ? (
              <ul className="mt-3 divide-y divide-stone-200 dark:divide-stone-800">
                {deletionHistoryQuery.data.map((deletion) => (
                  <li key={deletion.id} className="py-3 first:pt-0 last:pb-0">
                    <p className="text-sm font-semibold">{deletion.property_title} · {deletion.city || "City not provided"}</p>
                    <p className="mt-1 text-xs text-stone-600 dark:text-stone-400">
                      Owner {deletion.owner_email} · Deleted by {deletion.admin_email} · {new Date(deletion.deleted_at).toLocaleString()}
                    </p>
                    <p className="mt-1 text-sm text-stone-700 dark:text-stone-300">{deletion.reason}</p>
                    {deletion.moderation_history.length > 0 && (
                      <details className="mt-2 text-xs">
                        <summary className="cursor-pointer font-semibold">Earlier moderation history ({deletion.moderation_history.length})</summary>
                        <ul className="mt-2 space-y-2 pl-4">
                          {deletion.moderation_history.map((action, index) => (
                            <li key={`${action.created_at}-${index}`}>
                              {action.status === "removed" ? "Restricted" : "Restored"} · {new Date(action.created_at).toLocaleString()}
                              {action.admin_email ? ` · ${action.admin_email}` : ""}
                              {action.reason ? ` · ${action.reason}` : ""}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-stone-500">No listings have been permanently deleted.</p>
            )}
          </section>
        )}

        {showBookedHistory && (
          <section aria-label="Booked listing history" className="mt-5 rounded-2xl border border-stone-200 bg-white p-4 dark:border-stone-700 dark:bg-stone-950">
            <h2 className="font-semibold">Booked listing history</h2>
            {bookedHistoryQuery.isLoading ? (
              <p role="status" className="mt-3 text-sm text-stone-500">Loading booked history…</p>
            ) : bookedHistoryQuery.isError ? (
              <p role="alert" className="mt-3 text-sm text-red-700">
                Couldn&apos;t load booked history: {getErrorMessage(bookedHistoryQuery.error)}{" "}
                <button type="button" className="font-semibold underline" onClick={() => void bookedHistoryQuery.refetch()}>Retry</button>
              </p>
            ) : bookedHistoryQuery.data?.length ? (
              <ul className="mt-3 divide-y divide-stone-200 dark:divide-stone-800">
                {bookedHistoryQuery.data.map((record) => (
                  <li key={record.id} className="py-3 first:pt-0 last:pb-0">
                    <p className="text-sm font-semibold">{record.owner_name} · Booked</p>
                    <p className="mt-1 text-xs text-stone-600 dark:text-stone-400">
                      Listed {new Date(record.listed_at).toLocaleString()} · Booked {new Date(record.booked_at).toLocaleString()} · Removed {new Date(record.removed_at).toLocaleString()}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-stone-500">No booked listings have been removed yet.</p>
            )}
          </section>
        )}

        <div className="mt-6 flex items-center justify-between gap-4">
          <p className="text-sm text-stone-600 dark:text-stone-300">
            {listingsQuery.data?.total ?? 0} listing{listingsQuery.data?.total === 1 ? "" : "s"}
            {listingsQuery.isFetching && listingsQuery.data ? " · Updating…" : ""}
          </p>
          <p className="hidden text-xs text-stone-500 sm:block">Restrictions are reversible; owners can see the reason.</p>
        </div>

        {listingsQuery.isLoading ? (
          <div aria-label="Loading listings" className="mt-4 grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="h-44 animate-pulse rounded-2xl bg-stone-200 dark:bg-stone-800" />
            ))}
          </div>
        ) : listingsQuery.isError ? (
          <div role="alert" className="mt-4 rounded-2xl bg-red-50 p-5 text-sm text-red-800">
            Couldn&apos;t load listings: {getErrorMessage(listingsQuery.error)}{" "}
            <button type="button" onClick={() => void listingsQuery.refetch()} className="font-semibold underline">Try again</button>
          </div>
        ) : listingsQuery.data?.items.length ? (
          <div className="mt-4 grid items-start gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            {listingsQuery.data.items.map((listing) => (
              <Card key={listing.id} className="overflow-hidden rounded-2xl border-stone-200 bg-white p-0 shadow-sm dark:border-stone-700 dark:bg-stone-950">
                <div className="grid grid-cols-[96px_minmax(0,1fr)]">
                  {listing.image_urls[0] ? (
                    <img src={listing.image_urls[0]} alt="" loading="lazy" className="h-28 w-full bg-stone-100 object-contain" />
                  ) : (
                    <div className="flex h-28 items-center justify-center bg-emerald-50 text-emerald-800">
                      <Building2 size={24} />
                    </div>
                  )}
                  <div className="min-w-0 p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">{listing.type}</p>
                        <h2 className="mt-0.5 line-clamp-1 text-sm font-semibold leading-snug">{listing.title}</h2>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        listing.status === "active"
                          ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                          : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                      }`}>
                        {listing.status === "active" ? "Public" : listing.status === "booked" ? "Booked" : "Restricted"}
                      </span>
                    </div>
                    <p className="mt-1 text-sm font-semibold text-emerald-800 dark:text-emerald-300">₹{Number(listing.price).toLocaleString("en-IN")}<span className="font-normal"> / month</span></p>
                    <p className="mt-0.5 line-clamp-1 text-xs text-stone-600 dark:text-stone-400">
                      {[listing.area, listing.city].filter(Boolean).join(", ") || "Location not provided"}
                    </p>
                    <p className="mt-1 line-clamp-1 text-xs text-stone-600 dark:text-stone-400">
                      {listing.owner_name || "Name not provided"} · {listing.owner_email}
                    </p>
                    {listing.status !== "active" && listing.moderation_reason && (
                      <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
                        <strong>Current restriction reason:</strong> {listing.moderation_reason}
                      </p>
                    )}
                    <div className="mt-4 flex flex-wrap gap-2">
                      {listing.status === "active" ? (
                        <Button
                          type="button"
                          variant="outline"
                          className="h-9 rounded-full border-amber-300 px-3 text-xs text-amber-900 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-200"
                          onClick={() => {
                            setRemovalId(removalId === listing.id ? null : listing.id);
                            setRemovalReason("");
                            setDeletionId(null);
                            moderationMutation.reset();
                            deletionMutation.reset();
                          }}
                        >
                          Restrict listing
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          disabled={moderationMutation.isPending}
                          onClick={() => moderationMutation.mutate({ id: listing.id, status: "active" })}
                          className="h-9 rounded-full bg-emerald-700 px-3 text-xs text-white hover:bg-emerald-800"
                        >
                          {moderationMutation.isPending && moderationMutation.variables?.id === listing.id && <Loader2 size={14} className="animate-spin" />}
                          Restore listing
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        className="h-9 rounded-full px-3 text-xs"
                        onClick={() => setHistoryListingId(historyListingId === listing.id ? null : listing.id)}
                      >
                        {historyListingId === listing.id ? "Hide history" : "Moderation history"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-9 rounded-full border-red-300 px-3 text-xs text-red-800 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
                        onClick={() => {
                        setDeletionId(deletionId === listing.id ? null : listing.id);
                        setDeletionReason("");
                        setDeletionConfirmation("");
                        setRemovalId(null);
                        deletionMutation.reset();
                        moderationMutation.reset();
                        }}
                      >
                        Permanently delete
                      </Button>
                    </div>
                    {historyListingId === listing.id && (
                      <div className="mt-3 rounded-xl border border-stone-200 p-3 dark:border-stone-800">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-700 dark:text-stone-300">Moderation history</h3>
                        {historyQuery.isLoading ? (
                          <p role="status" className="mt-2 text-xs text-stone-500">Loading history…</p>
                        ) : historyQuery.isError ? (
                          <p role="alert" className="mt-2 text-xs text-red-700">
                            Couldn&apos;t load history: {getErrorMessage(historyQuery.error)}{" "}
                            <button type="button" className="font-semibold underline" onClick={() => void historyQuery.refetch()}>Retry</button>
                          </p>
                        ) : historyQuery.data?.length ? (
                          <ul className="mt-2 space-y-3">
                            {historyQuery.data.map((action, index) => (
                              <li key={`${action.created_at}-${index}`} className="border-t border-stone-100 pt-2 text-xs leading-5 first:border-0 first:pt-0 dark:border-stone-800">
                                <p className="font-semibold">{action.status === "removed" ? "Restricted" : "Restored"} · {new Date(action.created_at).toLocaleString()}</p>
                                {action.admin_email && <p>By {action.admin_email}</p>}
                                {action.reason && <p>{action.reason}</p>}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-2 text-xs text-stone-500">No prior moderation actions.</p>
                        )}
                      </div>
                    )}
                    {removalId === listing.id && listing.status === "active" && (
                      <form
                        className="mt-4 rounded-2xl border border-amber-200 bg-amber-50/70 p-3 dark:border-amber-900 dark:bg-amber-950/30"
                        onSubmit={(event) => {
                          event.preventDefault();
                          moderationMutation.mutate({
                            id: listing.id,
                            status: "removed",
                            reason: removalReason.trim(),
                          });
                        }}
                      >
                        <label htmlFor={`reason-${listing.id}`} className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                          Reason shown to the owner
                        </label>
                        <Textarea
                          id={`reason-${listing.id}`}
                          value={removalReason}
                          onChange={(event) => setRemovalReason(event.target.value)}
                          minLength={10}
                          maxLength={1000}
                          required
                          rows={3}
                          placeholder="Explain what needs to be corrected or why this listing is restricted."
                          className="mt-2 bg-white dark:bg-stone-950"
                        />
                        <p className="mt-1 text-xs text-stone-600 dark:text-stone-400">
                          The listing will disappear from public search. The owner will see this reason in their account.
                        </p>
                        <div className="mt-3 flex justify-end gap-2">
                          <Button type="button" variant="outline" onClick={() => setRemovalId(null)} className="h-9 rounded-full">
                            Cancel
                          </Button>
                          <Button
                            type="submit"
                            disabled={moderationMutation.isPending || removalReason.trim().length < 10}
                            className="h-9 rounded-full bg-amber-800 px-4 text-white hover:bg-amber-900"
                          >
                            {moderationMutation.isPending && <Loader2 size={14} className="animate-spin" />}
                            Confirm restriction
                          </Button>
                        </div>
                      </form>
                    )}
                    {deletionId === listing.id && (
                      <form
                        className="mt-3 rounded-2xl border border-red-200 bg-red-50/70 p-3 dark:border-red-900 dark:bg-red-950/30"
                        onSubmit={(event) => {
                          event.preventDefault();
                          deletionMutation.mutate({
                            id: listing.id,
                            reason: deletionReason.trim(),
                          });
                        }}
                      >
                        <p className="text-sm font-semibold text-red-900 dark:text-red-200">
                          Permanently delete this listing?
                        </p>
                        <p className="mt-1 text-xs leading-5 text-red-900 dark:text-red-200">
                          This removes the listing, its photos, saved links, and reports. It cannot be restored. The owner will retain this reason in their account, and the admin audit record will be kept.
                        </p>
                        <label htmlFor={`delete-reason-${listing.id}`} className="mt-3 block text-sm font-semibold">
                          Reason shown to the owner
                        </label>
                        <Textarea
                          id={`delete-reason-${listing.id}`}
                          value={deletionReason}
                          onChange={(event) => setDeletionReason(event.target.value)}
                          minLength={10}
                          maxLength={1000}
                          required
                          rows={2}
                          placeholder="Explain why this listing is being permanently deleted."
                          className="mt-2 bg-white dark:bg-stone-950"
                        />
                        <label htmlFor={`delete-confirm-${listing.id}`} className="mt-3 block text-xs font-semibold">
                          Type DELETE to confirm
                        </label>
                        <Input
                          id={`delete-confirm-${listing.id}`}
                          value={deletionConfirmation}
                          onChange={(event) => setDeletionConfirmation(event.target.value)}
                          autoComplete="off"
                          className="mt-1 h-9 bg-white dark:bg-stone-950"
                        />
                        <p className="mt-2 text-xs text-stone-600 dark:text-stone-300" aria-live="polite">
                          {!deletionReason.trim() || deletionReason.trim().length < 10
                            ? "Enter a reason of at least 10 characters"
                            : deletionConfirmation.trim() !== "DELETE"
                              ? "Type DELETE exactly to enable permanent deletion"
                              : "Ready to permanently delete this listing"}
                        </p>
                        <div className="mt-3 flex justify-end gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => setDeletionId(null)}
                            className="h-9 rounded-full"
                          >
                            Cancel
                          </Button>
                          <Button
                            type="submit"
                            disabled={
                              deletionMutation.isPending ||
                              deletionReason.trim().length < 10 ||
                              deletionConfirmation.trim() !== "DELETE"
                            }
                            className="h-9 rounded-full bg-red-700 px-4 text-white hover:bg-red-800"
                          >
                            {deletionMutation.isPending && <Loader2 size={14} className="animate-spin" />}
                            Confirm permanent deletion
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        ) : (
          <div className="mt-4 rounded-3xl border border-dashed border-stone-300 bg-white px-5 py-14 text-center dark:border-stone-700 dark:bg-stone-950">
            <Building2 className="mx-auto text-stone-400" size={30} />
            <h2 className="mt-3 font-semibold">No listings match these filters</h2>
            <p className="mt-1 text-sm text-stone-500">Try another city, status or search term.</p>
          </div>
        )}

        {listingsQuery.data && listingsQuery.data.total > PAGE_SIZE && (
          <div className="mt-5 flex items-center justify-between rounded-2xl border border-stone-200 bg-white p-3 dark:border-stone-700 dark:bg-stone-950">
            <Button type="button" variant="outline" disabled={offset === 0 || listingsQuery.isFetching} onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))} className="rounded-xl">
              <ArrowLeft /> Previous
            </Button>
            <span className="text-sm text-stone-600 dark:text-stone-300">
              {offset + 1}–{Math.min(offset + PAGE_SIZE, listingsQuery.data.total)} of {listingsQuery.data.total}
            </span>
            <Button type="button" variant="outline" disabled={offset + PAGE_SIZE >= listingsQuery.data.total || listingsQuery.isFetching} onClick={() => setOffset((value) => value + PAGE_SIZE)} className="rounded-xl">
              Next <ArrowRight />
            </Button>
          </div>
        )}
      </div>
    </main>
  );
}
