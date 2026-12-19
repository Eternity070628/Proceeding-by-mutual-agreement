module.exports = ({ config }) => {
  const apiUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (!apiUrl) return config;
  return { ...config, extra: { ...config.extra, apiUrl } };
};
