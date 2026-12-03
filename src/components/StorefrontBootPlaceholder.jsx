import ScrollingLoader from './ScrollingLoader.jsx';

export default function StorefrontBootPlaceholder() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-white text-blue-600">
      <ScrollingLoader size={20} label="Loading storefront" />
    </div>
  );
}
