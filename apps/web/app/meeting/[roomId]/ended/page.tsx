import { EndedClient } from "../../../../components/meeting/EndedClient.tsx";

export default async function EndedMeetingPage({
  params,
}: {
  params: Promise<{ roomId: string }>;
}) {
  const { roomId } = await params;
  return <EndedClient roomId={roomId} />;
}
