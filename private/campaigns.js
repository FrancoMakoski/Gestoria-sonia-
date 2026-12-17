'use strict';

const sources = ['instagram', 'tiktok', 'facebook', 'google'];
const topics = ['transferencias', 'seguros', 'inmuebles', 'gestoria', 'asesoramiento'];
const campaigns = new Set(sources.flatMap(source => topics.map(topic => source + '_' + topic)));
const campaignOf = value => campaigns.has(value) ? value : null;

module.exports = { campaignOf };
