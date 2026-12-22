import { useEffect } from "react";
import { buildWebSocketUrl } from "../utils/webSocketUrl";


export default function useOrderSocket(
  orderId,
  onUpdate
) {
  useEffect(() => {

    if (!orderId) return;

    const ws =
      new WebSocket(buildWebSocketUrl(`/ws/orders/${orderId}/`));

    ws.onopen = () => {
      console.log(
        "Connected"
      );
    };

    ws.onmessage = (
      event
    ) => {

      const data =
        JSON.parse(
          event.data
        );

      onUpdate(data);
    };

    ws.onclose = () => {
      console.log(
        "Disconnected"
      );
    };

    return () => {
      ws.close();
    };

  }, [
    orderId,
    onUpdate
  ]);
}