export type CalendarEventDateTime = Readonly<
  { date: string; timeZone?: string } | { dateTime: string; timeZone?: string }
>;

export type CalendarAttendeeResponseStatus = "needsAction" | "declined" | "tentative" | "accepted";

export type CalendarAttendeeResponse = Readonly<{
  email: string;
  optional?: boolean;
  responseStatus: CalendarAttendeeResponseStatus;
}>;

export type CalendarPerson = Readonly<{
  email: string;
  self?: boolean;
}>;

export type CalendarEventResponse = Readonly<{
  kind: "calendar#event";
  etag: string;
  id: string;
  status: "confirmed" | "tentative" | "cancelled";
  created: string;
  updated: string;
  creator: CalendarPerson;
  organizer: CalendarPerson;
  start: CalendarEventDateTime;
  end: CalendarEventDateTime;
  iCalUID: string;
  sequence: number;
  attendees?: readonly CalendarAttendeeResponse[];
  eventType: "default";
}>;

export type CalendarErrorItem = Readonly<{
  message: string;
  domain: string;
  reason: string;
}>;

export type CalendarErrorBody = Readonly<{
  error: Readonly<{
    code: number;
    message: string;
    errors: readonly CalendarErrorItem[];
    status: string;
  }>;
}>;

export type CalendarProviderOptions = Readonly<{
  primaryEmail?: string;
  nextId?: () => string;
}>;

export type ValidatedEventInput = Readonly<{
  id?: string;
  summary?: string;
  description?: string;
  location?: string;
  status: "confirmed" | "tentative";
  start: CalendarEventDateTime;
  end: CalendarEventDateTime;
  attendees: readonly CalendarAttendeeResponse[];
}>;

export type CalendarResourceTarget = Readonly<{
  calendarId: string;
  eventId: string;
}>;
