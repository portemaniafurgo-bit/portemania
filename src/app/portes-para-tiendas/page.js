import ServiceLanding, { serviceMetadata } from "@/components/landing/ServiceLanding";

export async function generateMetadata() {
  return serviceMetadata("porte_tienda");
}

export const revalidate = 3600;

export default function Page() {
  return <ServiceLanding serviceKey="porte_tienda" />;
}
